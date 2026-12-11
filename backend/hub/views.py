from pathlib import Path
from datetime import timedelta
import csv
import hashlib
import json
from uuid import UUID
from django.core import signing
from django.conf import settings
from django.contrib.auth import authenticate, login, logout
from django.contrib.auth import update_session_auth_hash
from django.contrib.auth.tokens import default_token_generator
from django.contrib.auth.password_validation import validate_password
from django.utils.encoding import force_str
from django.utils.http import urlsafe_base64_decode, urlsafe_base64_encode
from django.utils.encoding import force_bytes
from django.core.mail import EmailMessage
from django.template.loader import render_to_string
from django.db import transaction, connection, DatabaseError, IntegrityError
from django.db.models import Q, F, Value, Case, When, CharField, Max
from django.db.models.fields.json import KeyTextTransform
from django.db.models.functions import Cast, Coalesce, Concat, Lower, NullIf, Trim
from django.http import FileResponse, Http404, HttpResponse
from django.core.files.uploadedfile import SimpleUploadedFile
from django.middleware.csrf import get_token
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.dateparse import parse_date
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_protect
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework.permissions import AllowAny
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError, MethodNotAllowed
from rest_framework.throttling import AnonRateThrottle
from .models import *
from .access import *
from .compliance import *
from .serializers import *
from .files import validate_upload
from .recovery import recovery_configured
from .audit import write_audit
from .audit import suppress_model_audit
from .scanning import verified_file
from .storage import (create_presigned_upload, delete_r2_object, evidence_object_key,
                     pending_object_key, pending_upload_contents, publish_pending_upload)
from .files import validate_upload_metadata
from .notifications import notify, notify_reviewers, scoped_users, visible_notifications


def audit(user, area, action, record, **detail):
    write_audit(user, area, action, record, **detail)


class NotificationsView(APIView):
    def get(self, request):
        rows = visible_notifications(request.user)
        labels = {'assigned': 'You were assigned a requirement', 'review_requested': 'Evidence is ready for review',
                  'review_decided': 'Your evidence received a review decision',
                  'ready_for_completion': 'A requirement is ready for completion review',
                  'requirement_completed': 'A requirement was completed',
                  'requirement_reopened': 'A requirement was reopened'}
        return Response({'unread_count': sum(row.read_at is None for row in rows), 'results': [
            {'id': row.pk, 'kind': row.kind, 'message': labels[row.kind],
             'requirement_id': row.requirement_id, 'requirement_title': row.requirement.title,
             'cycle_id': row.requirement.area.cycle_id, 'area_title': row.requirement.area.title,
             'created_at': row.created_at, 'read_at': row.read_at} for row in rows[:100]]})

    def post(self, request, pk=None):
        rows = visible_notifications(request.user)
        if pk is not None:
            rows = [row for row in rows if row.pk == pk]
            if not rows:
                raise Http404
        Notification.objects.filter(pk__in=[row.pk for row in rows], read_at__isnull=True).update(read_at=timezone.now())
        return Response(status=204)


def notify_if_ready(requirement, actor, event_key, previous_status):
    fresh = with_evidence(Requirement.objects).get(pk=requirement.pk)
    if previous_status != 'ready_for_completion_review' and requirement_result(fresh)['status'] == 'ready_for_completion_review':
        notify(fresh, scoped_users(fresh, ['coordinator']), actor, 'ready_for_completion', event_key)


def payload(serializer_class, request, **kwargs):
    serializer = serializer_class(data=request.data, **kwargs)
    serializer.is_valid(raise_exception=True)
    return serializer


def query_id(request, name):
    value = request.query_params.get(name)
    if value is not None and (len(value) > 12 or not value.isascii() or not value.isdecimal() or int(value) < 1):
        raise ValidationError({name: 'Use a positive numeric identifier.'})
    return value


def next_code(queryset, prefix):
    """Generate the first unused code while the owning cycle is locked."""
    existing = set(queryset.filter(code__startswith=prefix).values_list('code', flat=True))
    number = 1
    while f'{prefix}{number:03d}' in existing:
        number += 1
    return f'{prefix}{number:03d}'


def query_text(request, name='q'):
    value = request.query_params.get(name, '').strip()
    if len(value) > 120:
        raise ValidationError({name: 'Use 120 characters or fewer.'})
    return value


def user_data(user):
    return {'id': user.id, 'name': user.get_full_name() or user.username, 'username': user.username,
            'is_staff': user.is_staff, 'assignments': list(user.assignments.values('role', 'cycle_id', 'area_id')),
            'can_view_security_audit': user.has_perm('hub.view_security_audit')}


class CsrfView(APIView):
    permission_classes = [AllowAny]

    def get(self, request):
        return Response({'csrfToken': get_token(request)})


class HealthView(APIView):
    """Minimal unauthenticated readiness probe; it discloses no application data."""
    permission_classes = [AllowAny]

    def get(self, request):
        try:
            with connection.cursor() as cursor:
                cursor.execute('SELECT 1')
        except DatabaseError:
            return Response({'status': 'unavailable'}, status=503)
        return Response({'status': 'ok'})


class LoginThrottle(AnonRateThrottle):
    scope = 'login'


@method_decorator(csrf_protect, name='dispatch')
class LoginView(APIView):
    permission_classes = [AllowAny]
    throttle_classes = [LoginThrottle]

    def get_throttles(self):
        return [] if settings.RESTRICTED_TEST_MODE else super().get_throttles()

    def post(self, request):
        identifier = request.data.get('username', '')
        password = request.data.get('password', '')
        if not isinstance(identifier, str) or not isinstance(password, str):
            raise ValidationError('Enter a username and password.')
        accounts = (list(User.objects.filter(Q(username__iexact=identifier) | Q(email__iexact=identifier))
                         .distinct()[:2]) if 0 < len(identifier) <= 254 and len(password) <= 4096 else [])
        # Fail closed on username/email or case-folding collisions; never choose an arbitrary account.
        account = accounts[0] if len(accounts) == 1 else None
        user = authenticate(request, username=account.username, password=password) if account else None
        if user is None:
            audit(None, None, 'login_failed', 'authentication')
            raise PermissionDenied('Invalid username or password.')
        login(request, user)
        request.session.set_expiry(8 * 60 * 60 if request.data.get('remember') is True else 0)
        audit(user, None, 'login', user.username)
        return Response(user_data(user))


class LogoutView(APIView):
    def post(self, request):
        user = request.user
        audit(user, None, 'logout', f'user:{user.pk}')
        logout(request)
        return Response({'detail': 'Signed out.'})


class PasswordChangeView(APIView):
    def post(self, request):
        data = payload(PasswordChangeInput, request, context={'request': request}).validated_data
        if not request.user.check_password(data['current_password']):
            raise ValidationError({'current_password': 'Your current password is incorrect.'})
        request.user.set_password(data['new_password'])
        request.user.save(update_fields=['password'])
        update_session_auth_hash(request, request.user)
        audit(request.user, None, 'password_changed', request.user.username)
        return Response({'detail': 'Password changed.'})


class PasswordResetRequestView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        data = payload(PasswordResetRequestInput, request).validated_data
        audit(None, None, 'recovery_requested', 'password-recovery')
        if not recovery_configured():
            return Response({'detail': 'Password recovery email is not configured. Contact an administrator for recovery.'})
        matching_users = list(User.objects.filter(email__iexact=data['email'], is_active=True)[:2])
        user = matching_users[0] if len(matching_users) == 1 else None
        if user and user.has_usable_password():
            uid = urlsafe_base64_encode(force_bytes(user.pk))
            token = default_token_generator.make_token(user)
            # Fragments are not sent in HTTP requests or included in standard proxy access logs.
            reset_url = settings.PASSWORD_RESET_FRONTEND_URL.rstrip('/') + '/#reset=1&uid=' + uid + '&token=' + token
            message = EmailMessage(
                render_to_string('hub/password_reset_subject.txt').strip(),
                render_to_string('hub/password_reset_email.txt', {'reset_url': reset_url}),
                settings.DEFAULT_FROM_EMAIL, [user.email],
            )
            try:
                delivered = message.send(fail_silently=False)
                if delivered == 1:
                    audit(user, None, 'recovery_email_accepted', f'user:{user.pk}')
            except Exception:
                # Do not log the exception: mail transports can include message data.
                pass
        return Response({'detail': 'If an active account matches, follow the recovery instructions if they arrive. Otherwise contact an administrator.'})


class PasswordResetConfirmView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        audit(None, None, 'recovery_confirmation_attempted', 'password-recovery')
        if not recovery_configured():
            raise ValidationError('Password recovery email is not configured. Contact an administrator for recovery.')
        data = payload(PasswordResetConfirmInput, request).validated_data
        try:
            user_id = int(force_str(urlsafe_base64_decode(data['uid'])))
            if user_id < 1:
                raise ValueError('Invalid user ID')
        except (ValueError, TypeError, OverflowError):
            raise ValidationError('This password recovery link is invalid or has expired.')
        with transaction.atomic():
            user = User.objects.select_for_update().filter(pk=user_id, is_active=True).first()
            if not user or not default_token_generator.check_token(user, data['token']):
                raise ValidationError('This password recovery link is invalid or has expired.')
            validate_password(data['new_password'], user)
            user.set_password(data['new_password'])
            user.save(update_fields=['password'])
            audit(user, None, 'password_reset', user.username)
        return Response({'detail': 'Password reset. You can now sign in.'})


class MeView(APIView):
    def get(self, request):
        return Response(user_data(request.user))


def scoped_requirements(user):
    return with_evidence(Requirement.objects.filter(area__in=areas_for(user)))


def req_data(req, user, detail=False):
    result_data = requirement_result(req)
    certification = result_data.pop('latest_certification')
    is_coordinator = areas_for(user, ['coordinator']).filter(pk=req.area_id).exists()
    can_certify = req.area.cycle.status == 'active' and not req.area.cycle.archived_at and not req.area.archived_at and not req.archived_at and is_coordinator
    result = {'id': req.id, 'code': req.code, 'title': req.title, 'description': req.description,
        'area': req.area_id, 'area_title': req.area.title, 'icon': req.area.icon, 'cycle': req.area.cycle_id,
        'responsible': req.responsible, 'responsible_user': req.responsible_user_id, 'deadline': req.deadline, 'active': req.active,
        'applicable': req.applicable, 'exclusion_reason': req.exclusion_reason,
        'archived_at': req.archived_at or req.area.archived_at or req.area.cycle.archived_at,
        'archived_by': req.archived_by_id if req.archived_at and is_coordinator else req.area.archived_by_id if req.area.archived_at and is_coordinator else None,
        'archive_reason': req.archive_reason if req.archived_at else req.area.archive_reason if req.area.archived_at else req.area.cycle.archive_reason if req.area.cycle.archived_at else '', **result_data,
        'criteria_revision': req.criteria_revision,
        'legacy_submission_mode': req.legacy_submission_mode,
        'can_manage': can_certify,
        'can_assign': can_certify,
        'can_upload': req.area.cycle.status == 'active' and not req.area.cycle.archived_at and not req.area.archived_at and not req.archived_at and (is_active_assignee(user, req) or can_certify),
        'can_archive': can_certify, 'can_restore': bool(req.archived_at) and req.area.cycle.status == 'active' and not req.area.cycle.archived_at and not req.area.archived_at and areas_for(user, ['coordinator']).filter(pk=req.area_id).exists()}
    if detail:
        result['assignments'] = [assignment_data(a) for a in req.user_assignments.filter(active=True).select_related('user')]
        result['items'] = [{'id': i.id, 'label': i.label, 'criteria': i.criteria, 'mandatory': i.mandatory,
                            'status': package_item_state(req, i, user) if req.packages.exists() else item_state(i),
                            'mappings': [mapping_data(m, user) for m in visible_mappings_for(user, i.mappings.all())]}
                           for i in req.items.all()]
        result['certifications'] = [certification_data(c) for c in req.certifications.all()]
        result['packages'] = [package_data(p, user) for p in visible_packages_for(user, req.packages.all())]
        result['package_choices'] = [
            {'mapping': mapping.id, 'item': mapping.item_id, 'item_label': mapping.item.label,
             'document_title': mapping.document.title, 'version': version.id,
             'version_number': version.number, 'original_name': version.original_name,
             'checksum': version.checksum, 'valid_until': version.valid_until}
            for item in req.items.all() for mapping in visible_mappings_for(user, item.mappings.all())
            if mapping.document.area_id == req.area_id
            for version in mapping.document.versions.all() if can_version(user, version)
        ] if result['can_upload'] else []
        result['applicability_history'] = [applicability_data(d) for d in req.applicability_decisions.all()]
        result['archive_history'] = [{'action': e.action, 'reason': e.detail.get('reason', ''), 'actor': e.actor.get_full_name() or e.actor.username if e.actor else 'System', 'created_at': e.created_at} for e in AuditEvent.objects.filter(area=req.area, action__in=['requirement_archived', 'requirement_restored'], detail__requirement=req.id).select_related('actor').order_by('-id')] if is_coordinator else []
        result['certification_candidates'] = [certification_candidate(s) for item in req.items.all()
            for mapping in item.mappings.all() for s in mapping.submissions.all()
            if s.id == next(iter(mapping.submissions.all()), s).id and submission_state(s) == 'approved']
        result['package_certification_candidates'] = [package_data(p, user) for p in req.packages.all()
            if can_certify and package_is_ready(p, req)]
        result['can_complete'] = can_certify and result['status'] == 'ready_for_completion_review'
        result['can_reopen'] = can_certify and certification_is_open(req)
    return result


def package_item_state(requirement, item, user):
    visible_attempts = list(visible_packages_for(user, requirement.packages.all()))
    for status, display in [('submitted', 'pending'), ('revisions_requested', 'revision_requested'),
                            ('approved', 'approved'), ('draft', 'draft')]:
        if any(package.status == status and (status != 'approved' or package_is_ready(package, requirement)) and
               any(entry.mapping.item_id == item.id for entry in package.items.all())
               for package in visible_attempts):
            return display
    if any(package.status == 'approved' and package_is_ready(package, requirement) and
           any(entry.mapping.item_id == item.id and can_version(user, entry.version) for entry in package.items.all())
           for package in requirement.packages.all()):
        return 'approved'
    return 'missing'


def assignment_data(assignment):
    return {'id': assignment.id, 'user': assignment.user_id,
            'name': assignment.user.get_full_name() or assignment.user.username,
            'username': assignment.user.username, 'active': assignment.active,
            'assigned_by': assignment.assigned_by.get_full_name() or assignment.assigned_by.username,
            'created_at': assignment.created_at}


def assignment_candidates(requirement):
    """Only active Custodians with an exact area grant may be assigned/steward."""
    users = User.objects.filter(is_active=True, assignments__role='custodian',
                                assignments__cycle=requirement.area.cycle,
                                assignments__area=requirement.area).distinct().order_by('username')
    return [{'id': user.id, 'name': user.get_full_name() or user.username, 'username': user.username} for user in users]


def certification_data(certification):
    return {'id': certification.id, 'outcome': certification.outcome, 'rationale': certification.rationale,
            'coordinator': certification.coordinator.get_full_name() or certification.coordinator.username,
            'created_at': certification.created_at, 'legacy': certification.outcome == 'complete' and not certification_has_support(certification),
            'criteria_snapshot': certification.criteria_snapshot,
            'evidence': [link.snapshot for link in certification.evidence.all()],
            'packages': [link.snapshot for link in certification.packages.all()]}


def package_item_snapshot(entry):
    version = entry.version
    return {'mapping': entry.mapping_id, 'item': entry.mapping.item_id,
            'item_label': entry.mapping.item.label, 'document': str(entry.mapping.document_id),
            'document_title': entry.mapping.document.title, 'version': version.id,
            'version_number': version.number, 'original_name': version.original_name,
            'checksum': version.checksum, 'valid_until': version.valid_until.isoformat() if version.valid_until else None,
            'note': entry.note}


def package_data(package, user):
    requirement = package.requirement
    writable = requirement.area.cycle.status == 'active' and not requirement.area.cycle.archived_at and not requirement.area.archived_at and not requirement.archived_at
    editable = package.status == 'draft' and package.owner_id == user.id and writable
    reviewable = package.status == 'submitted' and writable and not certification_is_open(requirement) and (
        areas_for(user, REVIEW_ROLES).filter(pk=requirement.area_id).exists()) and user.id != package.owner_id and not any(
            entry.version.uploaded_by_id == user.id for entry in package.items.all())
    return {'id': package.id, 'requirement': requirement.id, 'requirement_title': requirement.title,
            'number': package.number, 'owner': package.owner.get_full_name() or package.owner.username,
            'owner_id': package.owner_id, 'source_attempt': package.source_attempt_id,
            'source_attempt_number': package.source_attempt.number if package.source_attempt_id else None,
            'status': package.status, 'notes': package.notes, 'criteria_revision': package.criteria_revision,
            'criteria_snapshot': package.criteria_snapshot, 'withdrawal_reason': package.withdrawal_reason,
            'created_at': package.created_at, 'submitted_at': package.submitted_at, 'resolved_at': package.resolved_at,
            'items': [{**(entry.snapshot or package_item_snapshot(entry)), 'content_type': entry.version.content_type} for entry in package.items.all()],
            'decision': {'outcome': package.decision.outcome, 'comment': package.decision.comment,
                         'reviewer': package.decision.reviewer.get_full_name() or package.decision.reviewer.username,
                         'created_at': package.decision.created_at} if hasattr(package, 'decision') else None,
            'can_edit': editable, 'can_submit': editable, 'can_withdraw': package.status == 'submitted' and package.owner_id == user.id and writable,
            'can_review': reviewable,
            'can_resubmit': package.status in ('approved', 'revisions_requested', 'withdrawn') and writable and (is_active_assignee(user, requirement) or is_scoped_coordinator(user, requirement.area)),
            'requires_override': is_scoped_coordinator(user, requirement.area) and not is_active_assignee(user, requirement)}


def applicability_data(decision):
    return {'id': decision.id, 'applicable': decision.applicable, 'reason': decision.reason,
            'coordinator': decision.coordinator.get_full_name() or decision.coordinator.username,
            'created_at': decision.created_at}


def certification_is_open(requirement):
    latest = next(iter(requirement.certifications.all()), None)
    return bool(latest and latest.outcome == 'complete')


def criteria_snapshot(requirement):
    return {'revision': requirement.criteria_revision, 'code': requirement.code, 'title': requirement.title,
            'cycle': requirement.area.cycle_id, 'area': requirement.area_id,
            'instrument': requirement.area.cycle.instrument, 'description': requirement.description,
            'items': [{'id': item.id, 'label': item.label, 'criteria': item.criteria, 'mandatory': item.mandatory}
                      for item in requirement.items.all()]}


def certification_candidate(sub):
    version = sub.version
    return {'submission': sub.id, 'item': sub.mapping.item_id, 'item_label': sub.mapping.item.label,
            'submission_criteria_revision': sub.criteria_revision,
            'document': str(sub.mapping.document_id), 'document_title': sub.mapping.document.title,
            'version': version.id, 'version_number': version.number, 'original_name': version.original_name,
            'checksum': version.checksum, 'valid_until': version.valid_until.isoformat() if version.valid_until else None,
            'review_decision': sub.decision.id}


def submission_data(sub, user):
    decision = getattr(sub, 'decision', None)
    version = sub.version
    current = sub.mapping.submissions.order_by('-id').first().id == sub.id
    return {'id': sub.id, 'mapping': sub.mapping_id, 'version': sub.version_id, 'version_number': sub.version.number,
        'content_type': sub.version.content_type,
        'criteria_revision': sub.criteria_revision,
        'original_name': version.original_name, 'checksum': version.checksum,
        'valid_until': version.valid_until, 'uploaded_by': version.uploaded_by.get_full_name() or version.uploaded_by.username,
        'document_title': sub.mapping.document.title, 'document': str(sub.mapping.document_id),
        'item_label': sub.mapping.item.label, 'requirement': sub.mapping.item.requirement_id,
        'requirement_title': sub.mapping.item.requirement.title, 'submitted_at': sub.submitted_at,
        'submitted_by': sub.submitted_by.get_full_name() or sub.submitted_by.username,
        'status': submission_state(sub), 'current': current,
        'can_review': current and not decision and submission_state(sub) != 'outdated'
            and not certification_is_open(sub.mapping.item.requirement)
            and sub.version.uploaded_by_id != user.id and sub.submitted_by_id != user.id
            and sub.mapping.item.requirement.area.cycle.status == 'active'
            and not sub.mapping.item.requirement.archived_at
            and not sub.mapping.item.requirement.area.archived_at
            and not sub.mapping.item.requirement.area.cycle.archived_at
            and areas_for(user, REVIEW_ROLES).filter(pk=sub.mapping.item.requirement.area_id).exists(),
        'decision': {'outcome': decision.outcome, 'comment': decision.comment,
                     'reviewer': decision.reviewer.get_full_name() or decision.reviewer.username,
                     'created_at': decision.created_at} if decision else None}


def mapping_data(mapping, user):
    return {'id': mapping.id, 'document': str(mapping.document_id), 'document_title': mapping.document.title,
            'item': mapping.item_id,
            'submissions': [submission_data(s, user) for s in visible_submissions_for(user, mapping.submissions.all())]}


def version_data(version):
    return {'id': version.id, 'number': version.number, 'original_name': version.original_name,
            'content_type': version.content_type, 'size': version.size, 'checksum': version.checksum,
            'uploaded_by': version.uploaded_by.get_full_name() or version.uploaded_by.username,
            'uploaded_at': version.uploaded_at, 'valid_until': version.valid_until,
            'download_url': f'/api/document-versions/{version.id}/download/'}


def doc_data(doc, user):
    versions = [version_data(v) for v in doc.versions.all() if can_version(user, v)]
    mappings = visible_mappings_for(user, doc.mappings.all()).select_related('item__requirement', 'document').annotate(
        can_open_requirement=Case(When(item__requirement__area__in=areas_for(user), then=Value(True)), default=Value(False))
    )
    linked_mappings = []
    for mapping in mappings:
        data = mapping_data(mapping, user)
        if mapping.can_open_requirement:
            requirement = mapping.item.requirement
            data.update(requirement=requirement.id, requirement_title=requirement.title,
                        requirement_code=requirement.code, item_label=mapping.item.label)
        linked_mappings.append(data)
    return {'id': str(doc.id), 'title': doc.title, 'category': doc.category, 'created_at': doc.created_at, 'area': doc.area_id,
        'area_title': doc.area.title, 'cycle': doc.area.cycle_id, 'versions': versions,
        'custodian': doc.custodian.get_full_name() or doc.custodian.username,
        'steward': (doc.steward.get_full_name() or doc.steward.username) if doc.steward else None,
        'steward_id': doc.steward_id,
        'can_upload': doc.area.cycle.status == 'active' and not doc.area.cycle.archived_at and not doc.area.archived_at and (doc.steward_id == user.id or is_scoped_coordinator(user, doc.area)),
        'can_delegate_stewardship': doc.area.cycle.status == 'active' and not doc.area.cycle.archived_at and not doc.area.archived_at and is_scoped_coordinator(user, doc.area),
        'mappings': linked_mappings}


class CyclesView(APIView):
    def get(self, request):
        archived = request.query_params.get('archived', '')
        if archived not in ('', '1'):
            raise ValidationError({'archived': 'Use 1 to include archived cycles.'})
        records = Cycle.objects.filter(areas__in=areas_for(request.user)).distinct().order_by('-id')
        if not archived:
            records = records.filter(archived_at__isnull=True)
        return Response([{**{'id': cycle.id, 'title': cycle.title, 'program': cycle.program,
                            'instrument': cycle.instrument, 'status': cycle.status, 'is_demo': cycle.is_demo,
                            'closed_at': cycle.closed_at, 'archived_at': cycle.archived_at,
                             'archived_by': cycle.archived_by_id if has_cyclewide_coordinator(request.user, cycle) else None,
                             'archive_reason': cycle.archive_reason if has_cyclewide_coordinator(request.user, cycle) else ''},
                          'can_close': cycle.status == 'active' and not cycle.archived_at and has_cyclewide_coordinator(request.user, cycle),
                          'can_reopen': cycle.status == 'closed' and not cycle.archived_at and has_cyclewide_coordinator(request.user, cycle),
                          'can_archive': cycle.status == 'closed' and not cycle.archived_at and has_cyclewide_coordinator(request.user, cycle),
                          'can_restore': bool(cycle.archived_at) and has_cyclewide_coordinator(request.user, cycle)}
                         for cycle in records])


class CycleTransitionView(APIView):
    action = ''

    @transaction.atomic
    def post(self, request, pk):
        cycle = get_object_or_404(Cycle.objects.select_for_update(), pk=pk)
        if not has_cyclewide_coordinator(request.user, cycle):
            raise PermissionDenied('You do not have permission to manage this accreditation cycle.')
        data = payload(CycleTransitionInput, request).validated_data
        if cycle.archived_at:
            raise ValidationError('Restore the archived cycle before changing its lifecycle.')
        if self.action == 'close':
            if cycle.status != 'active':
                raise ValidationError('Only an active cycle can be closed.')
            cycle.status, cycle.closed_at = 'closed', timezone.now()
            action, detail = 'cycle_closed', 'Cycle closed. Records are now read-only.'
        else:
            if cycle.status != 'closed':
                raise ValidationError('Only a closed cycle can be reopened.')
            cycle.status, cycle.closed_at = 'active', None
            action, detail = 'cycle_reopened', 'Cycle reopened. Authorized work can resume.'
        cycle.save(update_fields=['status', 'closed_at'])
        for area in cycle.areas.all():
            audit(request.user, area, action, cycle.title, rationale=data['rationale'])
        return Response({'detail': detail, 'cycle': {'id': cycle.id, 'status': cycle.status, 'closed_at': cycle.closed_at}})


class CloseCycleView(CycleTransitionView):
    action = 'close'


class ReopenCycleView(CycleTransitionView):
    action = 'reopen'


class CycleArchiveView(APIView):
    @transaction.atomic
    def post(self, request, pk):
        cycle = get_object_or_404(Cycle.objects.select_for_update(), pk=pk)
        if not has_cyclewide_coordinator(request.user, cycle):
            raise PermissionDenied('A cycle-wide Coordinator grant is required.')
        reason = payload(CycleTransitionInput, request).validated_data['rationale']
        if cycle.status != 'closed' or cycle.archived_at:
            raise ValidationError('Only a closed, unarchived cycle can be archived.')
        cycle.archived_at, cycle.archived_by, cycle.archive_reason = timezone.now(), request.user, reason
        cycle.save(update_fields=['archived_at', 'archived_by', 'archive_reason'])
        for area in cycle.areas.all():
            audit(request.user, area, 'cycle_archived', cycle.title, cycle=cycle.id, reason=reason)
        return Response({'detail': 'Cycle archived; records remain available in archived views.', 'archived_at': cycle.archived_at})


class CycleRestoreView(APIView):
    @transaction.atomic
    def post(self, request, pk):
        cycle = get_object_or_404(Cycle.objects.select_for_update(), pk=pk)
        if not has_cyclewide_coordinator(request.user, cycle):
            raise PermissionDenied('A cycle-wide Coordinator grant is required.')
        reason = payload(CycleTransitionInput, request).validated_data['rationale']
        if cycle.status != 'closed' or not cycle.archived_at:
            raise ValidationError('Only an archived closed cycle can be restored.')
        cycle.archived_at, cycle.archived_by, cycle.archive_reason = None, None, ''
        cycle.save(update_fields=['archived_at', 'archived_by', 'archive_reason'])
        for area in cycle.areas.all():
            audit(request.user, area, 'cycle_restored', cycle.title, cycle=cycle.id, reason=reason)
        return Response({'detail': 'Cycle restored to Closed. Reopen separately to resume work.', 'archived_at': None})


class ArchiveView(APIView):
    """Cross-cycle index of archived lifecycle records the requester can access."""

    def get(self, request):
        record_type = request.query_params.get('type', '')
        if record_type not in ('', 'cycle', 'area', 'requirement'):
            raise ValidationError({'type': 'Use cycle, area, or requirement.'})
        cycle_id = query_id(request, 'cycle')
        area_id = query_id(request, 'area')
        term = query_text(request, 'search')

        accessible_areas = areas_for(request.user).select_related('cycle')
        coordinator_area_ids = set(areas_for(request.user, ['coordinator']).values_list('id', flat=True))
        cyclewide_coordinator_ids = set(request.user.assignments.filter(
            role='coordinator', area__isnull=True).values_list('cycle_id', flat=True))

        def source(kind, record, archived_at):
            return {'type': kind, 'id': record.pk, 'title': record.title, 'archived_at': archived_at}

        def metadata_visible(kind, record):
            if kind == 'cycle':
                return record.pk in cyclewide_coordinator_ids
            area_id_for_record = record.area_id if kind == 'requirement' else record.pk
            return area_id_for_record in coordinator_area_ids

        def actor_name(record):
            actor = record.archived_by
            return (actor.get_full_name() or actor.username) if actor else None

        entries = []
        if record_type in ('', 'cycle'):
            cycles = Cycle.objects.filter(areas__in=accessible_areas).select_related('archived_by').distinct().order_by('-id')
            if cycle_id:
                cycles = cycles.filter(pk=cycle_id)
            if area_id:
                cycles = cycles.filter(areas__in=accessible_areas.filter(pk=area_id))
            if term:
                cycles = cycles.filter(title__icontains=term)
            for cycle in cycles.filter(archived_at__isnull=False):
                visible = cycle.pk in cyclewide_coordinator_ids
                entries.append({
                    'type': 'cycle', 'id': cycle.pk, 'title': cycle.title, 'code': '',
                    'cycle': {'id': cycle.pk, 'title': cycle.title}, 'area': None,
                    'archived_at': cycle.archived_at, 'archived_directly': True,
                    'direct_archived_at': cycle.archived_at,
                    'archive_source': source('cycle', cycle, cycle.archived_at),
                    'archive_reason': cycle.archive_reason if visible else '',
                    'archived_by': actor_name(cycle) if visible else None,
                    'direct_archive_reason': cycle.archive_reason if visible else '',
                    'direct_archived_by': actor_name(cycle) if visible else None,
                    'can_restore': visible and cycle.status == 'closed', 'restore_blocked_by': None,
                    'restore_unavailable_reason': ('A cycle must be closed before it can be restored.' if cycle.status != 'closed' else
                                                   'A cycle-wide Coordinator grant is required to restore this cycle.' if not visible else ''),
                    'responsible': '',
                })

        if record_type in ('', 'area'):
            areas = accessible_areas.select_related('archived_by', 'cycle__archived_by')
            if cycle_id:
                areas = areas.filter(cycle_id=cycle_id)
            if area_id:
                areas = areas.filter(pk=area_id)
            if term:
                areas = areas.filter(Q(title__icontains=term) | Q(code__icontains=term) |
                                     Q(cycle__title__icontains=term))
            areas = areas.filter(Q(archived_at__isnull=False) | Q(cycle__archived_at__isnull=False))
            for area in areas:
                inherited = bool(area.cycle.archived_at)
                source_kind, source_record = ('cycle', area.cycle) if inherited else ('area', area)
                source_date = source_record.archived_at
                visible = metadata_visible(source_kind, source_record)
                direct_visible = area.pk in coordinator_area_ids
                entries.append({
                    'type': 'area', 'id': area.pk, 'title': area.title, 'code': area.code,
                    'cycle': {'id': area.cycle_id, 'title': area.cycle.title},
                    'area': {'id': area.pk, 'title': area.title, 'code': area.code},
                    'archived_at': source_date, 'archived_directly': bool(area.archived_at),
                    'direct_archived_at': area.archived_at,
                    'archive_source': source(source_kind, source_record, source_date),
                    'archive_reason': source_record.archive_reason if visible else '',
                    'archived_by': actor_name(source_record) if visible else None,
                    'direct_archive_reason': area.archive_reason if direct_visible and area.archived_at else '',
                    'direct_archived_by': actor_name(area) if direct_visible and area.archived_at else None,
                    'can_restore': bool(area.archived_at) and not inherited and area.cycle.status == 'active' and area.pk in coordinator_area_ids,
                    'restore_blocked_by': ({'type': 'cycle', 'id': area.cycle_id, 'title': area.cycle.title} if inherited else None),
                    'restore_unavailable_reason': ('Reopen the cycle before restoring this area.' if area.archived_at and not inherited and area.cycle.status != 'active' else
                                                   'Coordinator access in this area is required to restore it.' if area.archived_at and not inherited and area.pk not in coordinator_area_ids else ''),
                    'responsible': '',
                })

        if record_type in ('', 'requirement'):
            requirements = Requirement.objects.filter(area__in=accessible_areas).select_related(
                'archived_by', 'area__archived_by', 'area__cycle__archived_by')
            if cycle_id:
                requirements = requirements.filter(area__cycle_id=cycle_id)
            if area_id:
                requirements = requirements.filter(area_id=area_id)
            if term:
                requirements = requirements.filter(Q(title__icontains=term) | Q(code__icontains=term) |
                                                   Q(description__icontains=term) | Q(responsible__icontains=term) |
                                                   Q(area__title__icontains=term) | Q(area__code__icontains=term) |
                                                   Q(area__cycle__title__icontains=term))
            requirements = requirements.filter(Q(archived_at__isnull=False) |
                                               Q(area__archived_at__isnull=False) |
                                               Q(area__cycle__archived_at__isnull=False))
            for requirement in requirements:
                area = requirement.area
                cycle = area.cycle
                if cycle.archived_at:
                    source_kind, source_record = 'cycle', cycle
                elif area.archived_at:
                    source_kind, source_record = 'area', area
                else:
                    source_kind, source_record = 'requirement', requirement
                source_date = source_record.archived_at
                visible = metadata_visible(source_kind, source_record)
                direct_visible = area.pk in coordinator_area_ids
                blocked_by = ({'type': 'cycle', 'id': cycle.pk, 'title': cycle.title} if cycle.archived_at else
                              {'type': 'area', 'id': area.pk, 'title': area.title} if area.archived_at else None)
                entries.append({
                    'type': 'requirement', 'id': requirement.pk, 'title': requirement.title, 'code': requirement.code,
                    'cycle': {'id': cycle.pk, 'title': cycle.title},
                    'area': {'id': area.pk, 'title': area.title, 'code': area.code},
                    'archived_at': source_date, 'archived_directly': bool(requirement.archived_at),
                    'direct_archived_at': requirement.archived_at,
                    'archive_source': source(source_kind, source_record, source_date),
                    'archive_reason': source_record.archive_reason if visible else '',
                    'archived_by': actor_name(source_record) if visible else None,
                    'direct_archive_reason': requirement.archive_reason if direct_visible and requirement.archived_at else '',
                    'direct_archived_by': actor_name(requirement) if direct_visible and requirement.archived_at else None,
                    'can_restore': bool(requirement.archived_at) and not cycle.archived_at and not area.archived_at and
                                   cycle.status == 'active' and area.pk in coordinator_area_ids,
                    'restore_blocked_by': blocked_by,
                    'restore_unavailable_reason': ('Reopen the cycle before restoring this requirement.' if requirement.archived_at and not blocked_by and cycle.status != 'active' else
                                                   'Coordinator access in this area is required to restore this requirement.' if requirement.archived_at and not blocked_by and area.pk not in coordinator_area_ids else ''),
                    'responsible': requirement.responsible,
                })

        return Response(sorted(entries, key=lambda entry: (entry['archived_at'], entry['type'], entry['id']), reverse=True))


class AreasView(APIView):
    def get(self, request):
        if request.query_params.get('assignment_candidates') == '1':
            cycle = get_object_or_404(Cycle, pk=query_id(request, 'cycle'))
            if not has_cyclewide_coordinator(request.user, cycle):
                raise PermissionDenied('A cycle-wide Coordinator grant is required.')
            users = User.objects.filter(is_active=True).exclude(pk=request.user.pk).order_by('username')
            return Response([{'id': u.pk, 'name': u.get_full_name() or u.username, 'username': u.username} for u in users])
        qs = areas_for(request.user)
        if query_id(request, 'cycle'):
            qs = qs.filter(cycle_id=request.query_params['cycle'])
        archived = request.query_params.get('archived', '')
        if archived not in ('', '1'):
            raise ValidationError({'archived': 'Use 1 to show archived areas.'})
        if not archived:
            qs = qs.filter(archived_at__isnull=True)
        return Response([area_data(a, request.user) for a in qs])

    @transaction.atomic
    def post(self, request):
        serializer = payload(AreaInput, request)
        cycle = serializer.validated_data.get('cycle')
        if not cycle:
            raise ValidationError({'cycle': 'Select a cycle.'})
        cycle = Cycle.objects.select_for_update().get(pk=cycle.pk)
        if not has_cyclewide_coordinator(request.user, cycle):
            raise PermissionDenied('A cycle-wide Coordinator grant is required to add an area.')
        if cycle.status != 'active':
            raise ValidationError('Areas can be added only in an active cycle.')
        # Revalidate after taking the cycle lock so concurrent code collisions are rejected cleanly.
        serializer = payload(AreaInput, request)
        data = serializer.validated_data
        user_ids = data.pop('assigned_users', [])
        role = data.pop('assignment_role', 'custodian')
        user_roles = data.pop('user_roles', None)
        if user_roles is None:
            user_roles = [{'user': user_id, 'role': role} for user_id in user_ids]
        user_ids = [entry['user'] for entry in user_roles]
        reason = data.pop('assignment_reason', '').strip()
        if len(user_ids) != len(set(user_ids)) or request.user.pk in user_ids:
            raise ValidationError({'assigned_users': 'Select distinct users other than yourself.'})
        users = list(User.objects.filter(pk__in=user_ids, is_active=True))
        if len(users) != len(user_ids):
            raise ValidationError({'assigned_users': 'All selected users must be active.'})
        if users and not reason:
            raise ValidationError({'assignment_reason': 'Enter a reason for assigning users.'})
        code = data.get('code') or next_code(Area.objects.filter(cycle=cycle), 'AREA-')
        area = serializer.save(cycle=cycle, code=code)
        roles_by_user = {entry['user']: entry['role'] for entry in user_roles}
        for user in users:
            role = roles_by_user[user.pk]
            with suppress_model_audit():
                grant = RoleAssignment.objects.create(user=user, cycle=cycle, area=area, role=role)
            audit(request.user, area, 'grant_created', f'grant:{grant.pk}', target_user_id=user.pk,
                  target_cycle_id=cycle.pk, target_area_id=area.pk, role=role, reason=reason)
        return Response(area_data(area, request.user), status=201)


class AreaAccessView(APIView):
    def area_for_manager(self, request, pk):
        area = get_object_or_404(Area.objects.select_related('cycle'), pk=pk)
        if not has_cyclewide_coordinator(request.user, area.cycle):
            raise PermissionDenied('A cycle-wide Coordinator grant is required.')
        return area

    def get(self, request, pk):
        area = self.area_for_manager(request, pk)
        grants = RoleAssignment.objects.filter(area=area, role__in=['reviewer', 'custodian', 'viewer']).select_related('user')
        users = User.objects.filter(Q(is_active=True) | Q(assignments__area=area)).exclude(pk=request.user.pk).distinct().order_by('username')
        return Response({'assignments': [{'user': g.user_id, 'name': g.user.get_full_name() or g.user.username,
                                        'username': g.user.username, 'role': g.role} for g in grants],
                         'candidates': [{'id': u.pk, 'name': u.get_full_name() or u.username, 'username': u.username, 'is_active': u.is_active} for u in users]})

    @transaction.atomic
    def post(self, request, pk):
        if 'user_roles' in request.data:
            data = payload(AreaBulkAccessInput, request).validated_data
            area = self.area_for_manager(request, pk)
            cycle = Cycle.objects.select_for_update().get(pk=area.cycle_id)
            area = Area.objects.select_for_update().get(pk=area.pk)
            if not has_cyclewide_coordinator(request.user, cycle):
                raise PermissionDenied('A cycle-wide Coordinator grant is required.')
            if cycle.status != 'active' or cycle.archived_at or area.archived_at:
                raise ValidationError('Assignments can be changed only in an active cycle.')
            user_ids = [entry['user'] for entry in data['user_roles']]
            if len(user_ids) != len(set(user_ids)) or request.user.pk in user_ids:
                raise ValidationError({'user_roles': 'Select distinct users other than yourself.'})
            users = {u.pk: u for u in User.objects.filter(pk__in=user_ids, is_active=True)}
            if len(users) != len(user_ids):
                raise ValidationError({'user_roles': 'All selected users must be active.'})
            for entry in data['user_roles']:
                if RoleAssignment.objects.filter(user_id=entry['user'], cycle=cycle, area=area, role=entry['role']).exists():
                    continue
                with suppress_model_audit():
                    grant = RoleAssignment.objects.create(user=users[entry['user']], cycle=cycle, area=area, role=entry['role'])
                audit(request.user, area, 'grant_created', f'grant:{grant.pk}', target_user_id=entry['user'],
                      target_cycle_id=cycle.pk, target_area_id=area.pk, role=entry['role'], reason=data['reason'])
            return Response({'detail': 'Assignments updated.'})
        data = payload(AreaAccessInput, request).validated_data
        area = self.area_for_manager(request, pk)
        cycle = Cycle.objects.select_for_update().get(pk=area.cycle_id)
        area = Area.objects.select_for_update().get(pk=area.pk)
        if not has_cyclewide_coordinator(request.user, cycle):
            raise PermissionDenied('A cycle-wide Coordinator grant is required.')
        if cycle.status != 'active' or cycle.archived_at or area.archived_at:
            raise ValidationError('Assignments can be changed only in an active cycle.')
        if data['user'] == request.user.pk:
            raise ValidationError('You cannot change your own assignment.')
        user = get_object_or_404(User, pk=data['user'])
        if data['action'] == 'add' and not user.is_active:
            raise ValidationError('Activate the user before adding access.')
        scope = dict(user=user, cycle=cycle, area=area, role=data['role'])
        grant = RoleAssignment.objects.filter(**scope).first()
        if data['action'] == 'add' and grant:
            raise ValidationError('This assignment already exists.')
        if data['action'] == 'remove' and not grant:
            raise ValidationError('This assignment no longer exists.')
        with suppress_model_audit():
            if grant:
                grant_id = grant.pk
                grant.delete()
            else:
                grant_id = RoleAssignment.objects.create(**scope).pk
        audit(request.user, area, 'grant_created' if data['action'] == 'add' else 'grant_revoked',
              f'grant:{grant_id}', target_user_id=user.pk, target_cycle_id=cycle.pk,
              target_area_id=area.pk, role=data['role'], reason=data['reason'])
        return Response({'detail': 'Assignment updated.'})


class AreaCommentsView(APIView):
    def get(self, request, pk):
        area = get_object_or_404(areas_for(request.user), pk=pk)
        comments = area.comments.select_related('author').order_by('created_at', 'id')
        return Response([{'id': c.pk, 'author': c.author.get_full_name() or c.author.username,
                          'text': c.text, 'created_at': c.created_at} for c in comments])

    @transaction.atomic
    def post(self, request, pk):
        area = get_object_or_404(areas_for(request.user, ['viewer']).select_related('cycle'), pk=pk)
        cycle = Cycle.objects.select_for_update().get(pk=area.cycle_id)
        area = Area.objects.select_for_update().get(pk=area.pk)
        if cycle.status != 'active' or cycle.archived_at or area.archived_at:
            raise ValidationError('Comments can be added only in an active cycle.')
        require_area(request.user, area, ['viewer'])
        data = payload(AreaCommentInput, request).validated_data
        comment = AreaComment.objects.create(area=area, author=request.user, text=data['text'])
        audit(request.user, area, 'area_comment_created', f'comment:{comment.pk}')
        return Response({'id': comment.pk, 'author': request.user.get_full_name() or request.user.username,
                         'text': comment.text, 'created_at': comment.created_at}, status=201)


def area_has_records(area):
    return (AreaComment.objects.filter(area=area).exists() or RoleAssignment.objects.filter(area=area).exists() or
            Requirement.objects.filter(area=area).exists() or
            Document.objects.filter(area=area).exists() or
            AuditEvent.objects.filter(area=area).exists())


def area_data(area, user):
    scoped_coordinator = area.cycle.status == 'active' and not area.cycle.archived_at and not area.archived_at and areas_for(user, ['coordinator']).filter(pk=area.pk).exists()
    can_restore = bool(area.archived_at) and area.cycle.status == 'active' and not area.cycle.archived_at and areas_for(user, ['coordinator']).filter(pk=area.pk).exists()
    return {'id': area.id, 'cycle': area.cycle_id, 'title': area.title, 'code': area.code, 'icon': area.icon,
            'order': area.order, 'archived_at': area.archived_at,
            'archived_by': area.archived_by_id if areas_for(user, ['coordinator']).filter(pk=area.pk).exists() else None,
            'archive_reason': area.archive_reason if areas_for(user, ['coordinator']).filter(pk=area.pk).exists() else '',
            'can_manage': scoped_coordinator, 'can_archive': scoped_coordinator, 'can_restore': can_restore,
            'can_delete': scoped_coordinator and not area.archived_at and not area_has_records(area),
            'can_upload': area.cycle.status == 'active' and not area.cycle.archived_at and not area.archived_at and areas_for(user, WRITE_ROLES).filter(pk=area.pk).exists(),
            **summary(with_evidence(area.requirements.all()))}


class AreaDetailView(APIView):
    @transaction.atomic
    def patch(self, request, pk):
        cycle_id = get_object_or_404(Area.objects.only('cycle_id'), pk=pk).cycle_id
        cycle = get_object_or_404(Cycle.objects.select_for_update(), pk=cycle_id)
        area = get_object_or_404(Area.objects.select_for_update().select_related('cycle'), pk=pk)
        if not areas_for(request.user, ['coordinator']).filter(pk=area.pk).exists():
            raise PermissionDenied('You do not have permission to manage this accreditation area.')
        if cycle.status != 'active' or cycle.archived_at or area.archived_at:
            raise ValidationError('Areas can be edited only in an active cycle.')
        serializer = payload(AreaInput, request, instance=area, partial=True)
        updated = serializer.save()
        audit(request.user, None, 'area_updated', updated.title, area_id=updated.id,
              area_code=updated.code, cycle_id=cycle.id)
        return Response(area_data(updated, request.user))

    @transaction.atomic
    def delete(self, request, pk):
        cycle_id = get_object_or_404(Area.objects.only('cycle_id'), pk=pk).cycle_id
        cycle = get_object_or_404(Cycle.objects.select_for_update(), pk=cycle_id)
        area = get_object_or_404(Area.objects.select_for_update().select_related('cycle'), pk=pk)
        if not areas_for(request.user, ['coordinator']).filter(pk=area.pk).exists():
            raise PermissionDenied('You do not have permission to manage this accreditation area.')
        if cycle.status != 'active' or cycle.archived_at or area.archived_at:
            raise ValidationError('Areas can be deleted only in an active cycle.')
        if area_has_records(area):
            raise ValidationError('Only an area with no linked assignments, requirements, documents, or audit history can be deleted.')
        area_id, area_title, area_code, cycle_id = area.id, area.title, area.code, cycle.id
        audit(request.user, None, 'area_deleted', area_title, area_id=area_id,
              area_code=area_code, cycle_id=cycle_id)
        area.delete()
        return Response(status=204)


class AreaArchiveView(APIView):
    action = 'archive'

    @transaction.atomic
    def post(self, request, pk):
        cycle_id = get_object_or_404(Area.objects.only('cycle_id'), pk=pk).cycle_id
        cycle = get_object_or_404(Cycle.objects.select_for_update(), pk=cycle_id)
        area = get_object_or_404(Area.objects.select_for_update().select_related('cycle'), pk=pk)
        if not areas_for(request.user, ['coordinator']).filter(pk=area.pk).exists():
            raise PermissionDenied('You do not have permission to manage this accreditation area.')
        reason = payload(CycleTransitionInput, request).validated_data['rationale']
        if cycle.status != 'active' or cycle.archived_at:
            raise ValidationError('Areas can be archived or restored only in an active cycle.')
        if self.action == 'restore':
            if not area.archived_at:
                raise ValidationError('This area is not archived.')
            area.archived_at, area.archived_by, area.archive_reason = None, None, ''
            audit_action = 'area_restored'
            message = 'Area restored to current monitoring.'
        else:
            if area.archived_at:
                raise ValidationError('This area is already archived.')
            area.archived_at, area.archived_by, area.archive_reason = timezone.now(), request.user, reason
            audit_action = 'area_archived'
            message = 'Area archived; its records remain available in archived views.'
        area.save(update_fields=['archived_at', 'archived_by', 'archive_reason'])
        audit(request.user, area, audit_action, area.title, area_id=area.pk, reason=reason)
        return Response({'detail': message, 'archived_at': area.archived_at})


class AreaRestoreView(AreaArchiveView):
    action = 'restore'


class ResponsibleUsersView(APIView):
    def get(self, request, pk):
        area = get_object_or_404(areas_for(request.user, ['coordinator']), pk=pk)
        term = query_text(request, 'search')
        page = query_id(request, 'page') or '1'
        users = User.objects.filter(is_active=True).annotate(search_name=Concat('first_name', Value(' '), 'last_name')).filter(
            Q(username__icontains=term) | Q(search_name__icontains=term)
        ).order_by('username')
        offset = (int(page) - 1) * 5
        matches = list(users[offset:offset + 6])
        return Response({'users': [{'id': u.pk, 'name': u.get_full_name() or u.username, 'username': u.username}
                                   for u in matches[:5]], 'has_more': len(matches) > 5})


class RequirementsView(APIView):
    def get(self, request, pk=None):
        qs = scoped_requirements(request.user)
        if pk is not None:
            return Response(req_data(get_object_or_404(qs, pk=pk), request.user, True))
        if query_id(request, 'cycle'):
            qs = qs.filter(area__cycle_id=request.query_params['cycle'])
        if query_id(request, 'area'):
            qs = qs.filter(area_id=request.query_params['area'])
        archived = request.query_params.get('archived', '')
        if archived not in ('', '1'):
            raise ValidationError({'archived': 'Use 1 to show archived records.'})
        if archived:
            qs = qs.filter(Q(archived_at__isnull=False) | Q(area__archived_at__isnull=False) | Q(area__cycle__archived_at__isnull=False))
        else:
            qs = qs.filter(archived_at__isnull=True, area__archived_at__isnull=True, area__cycle__archived_at__isnull=True)
        q = query_text(request, 'search')
        qs = qs.filter(Q(title__icontains=q) | Q(code__icontains=q) | Q(description__icontains=q) | Q(responsible__icontains=q))
        records = [req_data(r, request.user) for r in qs]
        status = request.query_params.get('status')
        return Response([r for r in records if not status or r['status'] == status])

    @transaction.atomic
    def post(self, request, pk=None):
        if pk is not None:
            raise MethodNotAllowed('POST')
        serializer = payload(RequirementInput, request)
        area = serializer.validated_data['area']
        require_area(request.user, area, ['coordinator'])
        lock_active_cycles(area.cycle_id)
        # Revalidate uniqueness after the cycle lock.
        serializer = payload(RequirementInput, request)
        code = serializer.validated_data.get('code') or next_code(Requirement.objects.filter(area=area), 'REQ-')
        req = serializer.save(created_by=request.user, code=code)
        ApplicabilityDecision.objects.create(requirement=req, coordinator=request.user, applicable=req.applicable,
            reason=serializer.validated_data.get('applicability_reason') or req.exclusion_reason or 'Initial applicable requirement.')
        audit(request.user, area, 'requirement_created', req.title, requirement=req.id)
        return Response(req_data(req, request.user, True), status=201)

    @transaction.atomic
    def patch(self, request, pk=None):
        if pk is None:
            raise MethodNotAllowed('PATCH')
        req = get_object_or_404(scoped_requirements(request.user), pk=pk)
        require_area(request.user, req.area, ['coordinator'])
        lock_active_cycles(req.area.cycle_id)
        req = Requirement.objects.select_for_update().get(pk=pk)
        require_unarchived_requirement(req)
        previous_status = requirement_result(with_evidence(Requirement.objects).get(pk=req.pk))['status']
        serializer = payload(RequirementInput, request, instance=req, partial=True)
        data = serializer.validated_data
        substantive = ('description' in data and data['description'] != req.description) or (
            'active' in data and data['active'] != req.active) or (
            'applicable' in data and data['applicable'] != req.applicable) or (
            'exclusion_reason' in data and data['exclusion_reason'] != req.exclusion_reason)
        if substantive and req.certifications.first() and req.certifications.first().outcome == 'complete':
            raise ValidationError('Reopen the requirement with a documented reason before changing criteria, activation, or applicability.')
        before = {k: str(getattr(req, k)) for k in data if hasattr(req, k)}
        prior_description = req.description
        prior_applicable = req.applicable
        prior_exclusion_reason = req.exclusion_reason
        serializer.save()
        if req.description != prior_description:
            req.criteria_revision += 1
            req.save(update_fields=['criteria_revision'])
            audit(request.user, req.area, 'criteria_revised', req.title, requirement=req.id,
                  revision=req.criteria_revision, before=prior_description, after=req.description,
                  reason=data['change_reason'])
        if req.applicable != prior_applicable or req.exclusion_reason != prior_exclusion_reason:
            decision = ApplicabilityDecision.objects.create(requirement=req, coordinator=request.user,
                applicable=req.applicable, reason=data['applicability_reason'])
            audit(request.user, req.area, 'applicability_decided', req.title,
                  decision=decision.id, applicable=req.applicable, reason=decision.reason)
        audit(request.user, req.area, 'requirement_updated', req.title, before=before,
              after={k: str(getattr(req, k)) for k in data if hasattr(req, k)})
        notify_if_ready(req, request.user, f'requirement:{req.pk}:updated:{timezone.now().isoformat()}', previous_status)
        return Response(req_data(req, request.user, True))


class RequirementArchiveView(APIView):
    @transaction.atomic
    def post(self, request, pk):
        req = get_object_or_404(scoped_requirements(request.user), pk=pk)
        require_area(request.user, req.area, ['coordinator'])
        reason = payload(CycleTransitionInput, request).validated_data['rationale']
        lock_active_cycles(req.area.cycle_id)
        req = Requirement.objects.select_for_update().select_related('area__cycle').get(pk=pk)
        require_area(request.user, req.area, ['coordinator'])
        if req.area.archived_at:
            raise ValidationError('Restore the archived area before changing requirement lifecycle.')
        if req.archived_at:
            raise ValidationError('This requirement is already archived.')
        req.archived_at, req.archived_by, req.archive_reason = timezone.now(), request.user, reason
        req.save(update_fields=['archived_at', 'archived_by', 'archive_reason'])
        audit(request.user, req.area, 'requirement_archived', req.title, requirement=req.id, reason=reason)
        return Response({'detail': 'Requirement archived; its records remain available in archived views.', 'archived_at': req.archived_at})


class RequirementRestoreView(APIView):
    @transaction.atomic
    def post(self, request, pk):
        req = get_object_or_404(scoped_requirements(request.user), pk=pk)
        require_area(request.user, req.area, ['coordinator'])
        reason = payload(CycleTransitionInput, request).validated_data['rationale']
        lock_active_cycles(req.area.cycle_id)
        req = Requirement.objects.select_for_update().select_related('area__cycle').get(pk=pk)
        require_area(request.user, req.area, ['coordinator'])
        if req.area.archived_at:
            raise ValidationError('Restore the archived area before changing requirement lifecycle.')
        if not req.archived_at:
            raise ValidationError('This requirement is not archived.')
        req.archived_at, req.archived_by, req.archive_reason = None, None, ''
        req.save(update_fields=['archived_at', 'archived_by', 'archive_reason'])
        audit(request.user, req.area, 'requirement_restored', req.title, requirement=req.id, reason=reason)
        return Response({'detail': 'Requirement restored to current monitoring.', 'archived_at': None})


class ItemsView(APIView):
    def get(self, request):
        qs = EvidenceItem.objects.filter(requirement__area__in=areas_for(request.user))
        if query_id(request, 'requirement'):
            qs = qs.filter(requirement_id=request.query_params['requirement'])
        return Response(list(qs.values('id', 'requirement_id', 'label', 'criteria', 'mandatory')))


class DocumentsView(APIView):
    def get(self, request, pk=None):
        qs = documents_for(request.user).select_related('area__cycle', 'custodian').prefetch_related('versions__uploaded_by')
        if pk:
            return Response(doc_data(get_object_or_404(qs, pk=pk), request.user))
        if query_id(request, 'cycle'):
            cycle_id = request.query_params['cycle']
            qs = qs.filter(
                Q(area__cycle_id=cycle_id) |
                Q(versions__in=visible_versions_for(request.user).filter(
                    submissions__mapping__item__requirement__area__cycle_id=cycle_id))
            ).distinct()
        q = query_text(request, 'search')
        visible_mapping_matches = visible_mappings_for(request.user).filter(
            item__requirement__title__icontains=q
        )
        # Search only document metadata and mappings visible to the requester.
        qs = qs.filter(Q(title__icontains=q) | Q(category__icontains=q) | Q(custodian__first_name__icontains=q) |
                       Q(custodian__last_name__icontains=q) | Q(mappings__in=visible_mapping_matches)).distinct()
        return Response([doc_data(d, request.user) for d in qs.order_by('-created_at')])

    def post(self, request, pk=None):
        if pk is not None:
            raise MethodNotAllowed('POST')
        return upload_document(request)


def upload_document(request, document_id=None):
    data = payload(UploadInput, request).validated_data
    idempotency_key = upload_idempotency_key(request)
    # Reject unauthorized work before application file-content validation.
    # The checks inside the transaction still govern concurrent changes.
    if document_id:
        candidate = get_object_or_404(Document.objects.filter(area__in=areas_for(request.user, WRITE_ROLES)), pk=document_id)
        require_area(request.user, candidate.area, WRITE_ROLES)
        if candidate.area.cycle.status != 'active':
            raise ValidationError('This cycle is not active. Closed and draft cycles are read-only.')
        require_document_steward_or_coordinator_override(
            request.user, candidate, data.get('override_reason'), 'version replacement')
    else:
        if not data.get('title') or not data.get('area') or not data.get('requirement'):
            raise ValidationError('A document title, owning area, and requirement are required.')
        area = get_object_or_404(areas_for(request.user, WRITE_ROLES), pk=data['area'])
        requirement = get_object_or_404(Requirement.objects.filter(area=area), pk=data['requirement'])
        if area.cycle.status != 'active':
            raise ValidationError('This cycle is not active. Closed and draft cycles are read-only.')
        require_assignee_or_coordinator_override(request.user, requirement, data.get('override_reason'), 'upload')
    name, content_type, contents, checksum = validate_upload(data['file'])
    fingerprint = upload_request_fingerprint(document_id, data, name, content_type, len(contents), checksum)
    if idempotency_key:
        replay = find_upload_replay(request.user, idempotency_key, fingerprint)
        if replay is not None:
            return replay
    storage_path = None
    try:
        with transaction.atomic():
            if document_id:
                doc = get_object_or_404(Document.objects.filter(area__in=areas_for(request.user, WRITE_ROLES)), pk=document_id)
                require_area(request.user, doc.area, WRITE_ROLES)
                lock_active_cycles(doc.area.cycle_id)
                doc = Document.objects.select_for_update().get(pk=doc.pk)
                overridden = require_document_steward_or_coordinator_override(
                    request.user, doc, data.get('override_reason'), 'version replacement')
            else:
                if not data.get('title') or not data.get('area') or not data.get('requirement'):
                    raise ValidationError('A document title, owning area, and requirement are required.')
                area = get_object_or_404(areas_for(request.user, WRITE_ROLES), pk=data['area'])
                requirement = get_object_or_404(Requirement.objects.filter(area=area), pk=data['requirement'])
                lock_active_cycles(area.cycle_id)
                overridden = require_assignee_or_coordinator_override(
                    request.user, requirement, data.get('override_reason'), 'upload')
                doc = Document.objects.create(title=data['title'], category=data['category'], area=area,
                                              custodian=request.user, steward=request.user)
            last = doc.versions.order_by('-number').first()
            version = DocumentVersion.objects.create(document=doc, number=last.number + 1 if last else 1,
                original_name=name, content_type=content_type, size=len(contents), checksum=checksum,
                uploaded_by=request.user, valid_until=data.get('valid_until'),
                idempotency_key=idempotency_key,
                idempotency_fingerprint=fingerprint if idempotency_key else '')
            settings.PRIVATE_MEDIA_ROOT.mkdir(parents=True, exist_ok=True)
            storage_path = settings.PRIVATE_MEDIA_ROOT / str(version.storage_key)
            with storage_path.open('xb') as output:
                output.write(contents)
            audit(request.user, doc.area, 'version_uploaded', doc.title, version=version.id, number=version.number,
                  steward=doc.steward_id, override=overridden,
                  override_reason=data.get('override_reason', '') if overridden else '')
    except IntegrityError:
        if storage_path and storage_path.exists():
            storage_path.unlink()
        if idempotency_key:
            replay = find_upload_replay(request.user, idempotency_key, fingerprint)
            if replay is not None:
                return replay
        raise
    except Exception:
        if storage_path and storage_path.exists():
            storage_path.unlink()
        raise
    return Response(doc_data(doc, request.user), status=201)


class UploadIdempotencyConflict(APIException):
    status_code = 409
    default_detail = 'This Idempotency-Key was already used for a different upload request.'
    default_code = 'idempotency_conflict'


class UploadStorageUnavailable(APIException):
    status_code = 503
    default_detail = 'Direct uploads are not available until private object storage is configured.'
    default_code = 'upload_storage_unavailable'


class UploadIntentExpired(APIException):
    status_code = 410
    default_detail = 'This upload has expired. Start a new upload.'
    default_code = 'upload_expired'


def direct_upload_scope(user, data):
    """Resolve and authorize upload scope before signing and again before finalization."""
    document_id = data.get('document')
    if document_id:
        document = get_object_or_404(
            Document.objects.filter(area__in=areas_for(user, WRITE_ROLES)), pk=document_id)
        require_area(user, document.area, WRITE_ROLES)
        if document.area.cycle.status != 'active':
            raise ValidationError('This cycle is not active. Closed and draft cycles are read-only.')
        overridden = require_document_steward_or_coordinator_override(
            user, document, data.get('override_reason'), 'version replacement')
        return {'document': document, 'area': document.area, 'requirement': None, 'overridden': overridden}

    if not data.get('title') or not data.get('area') or not data.get('requirement'):
        raise ValidationError('A document title, owning area, and requirement are required.')
    area = get_object_or_404(areas_for(user, WRITE_ROLES), pk=data['area'])
    requirement = get_object_or_404(Requirement.objects.filter(area=area), pk=data['requirement'])
    if area.cycle.status != 'active':
        raise ValidationError('This cycle is not active. Closed and draft cycles are read-only.')
    overridden = require_assignee_or_coordinator_override(
        user, requirement, data.get('override_reason'), 'upload')
    return {'document': None, 'area': area, 'requirement': requirement, 'overridden': overridden}


def upload_intent_data(intent):
    return {
        'document': str(intent.document_id) if intent.document_id else None,
        'area': intent.area_id,
        'requirement': intent.requirement_id,
        'title': intent.title,
        'category': intent.category,
        'valid_until': intent.valid_until,
        'override_reason': intent.override_reason,
    }


def direct_upload_fingerprint(document_id, data, name, content_type, size, checksum):
    return upload_request_fingerprint(document_id, data, name, content_type, size, checksum)


def prepared_upload_response(intent, *, status=201):
    if intent.completed_version_id:
        return Response({'completed': True, 'document': doc_data(intent.completed_version.document, intent.uploader)}, status=status)
    if timezone.now() >= intent.expires_at:
        raise UploadIntentExpired()
    try:
        upload_url, _ = create_presigned_upload(intent.storage_key, intent.content_type, intent.checksum)
    except Exception as error:
        raise UploadStorageUnavailable() from error
    return Response({
        'completed': False,
        'upload_id': str(intent.id),
        'upload_url': upload_url,
        'expires_at': timezone.now() + timedelta(seconds=settings.R2_UPLOAD_URL_TTL),
        'headers': {'Content-Type': intent.content_type, 'x-amz-meta-sha256': intent.checksum},
    }, status=status)


class UploadPrepareView(APIView):
    def post(self, request):
        data = payload(UploadPrepareInput, request).validated_data
        if not settings.R2_CONFIGURED:
            raise UploadStorageUnavailable()
        name, content_type = validate_upload_metadata(data['file_name'], data['file_size'])
        data['file_name'] = name
        idempotency_key = upload_idempotency_key(request)
        document_id = data.get('document')
        fingerprint = direct_upload_fingerprint(
            document_id, data, name, content_type, data['file_size'], data['checksum'])

        # Do not let a retry bypass a changed grant or stewardship decision.
        scope = direct_upload_scope(request.user, data)
        if idempotency_key:
            existing_version = DocumentVersion.objects.select_related('document').filter(
                uploaded_by=request.user, idempotency_key=idempotency_key).first()
            if existing_version:
                if existing_version.idempotency_fingerprint != fingerprint:
                    raise UploadIdempotencyConflict()
                if not can_version(request.user, existing_version):
                    raise Http404
                return Response({'completed': True, 'document': doc_data(existing_version.document, request.user)}, status=201)
            existing_intent = UploadIntent.objects.filter(
                uploader=request.user, idempotency_key=idempotency_key).first()
            if existing_intent:
                if existing_intent.request_fingerprint != fingerprint:
                    raise UploadIdempotencyConflict()
                direct_upload_scope(request.user, upload_intent_data(existing_intent))
                return prepared_upload_response(existing_intent)

        try:
            with transaction.atomic():
                lock_active_cycles(scope['area'].cycle_id)
                scope = direct_upload_scope(request.user, data)
                intent = UploadIntent.objects.create(
                    uploader=request.user,
                    document=scope['document'], area=scope['area'], requirement=scope['requirement'],
                    title=data.get('title', ''), category=data.get('category', 'Supporting Document'),
                    original_name=name, content_type=content_type, size=data['file_size'], checksum=data['checksum'],
                    valid_until=data.get('valid_until'), override_reason=data.get('override_reason', ''),
                    idempotency_key=idempotency_key, request_fingerprint=fingerprint,
                    expires_at=timezone.now() + timedelta(hours=24),
                )
        except IntegrityError:
            if idempotency_key:
                intent = UploadIntent.objects.filter(uploader=request.user, idempotency_key=idempotency_key).first()
                if intent and intent.request_fingerprint == fingerprint:
                    direct_upload_scope(request.user, upload_intent_data(intent))
                    return prepared_upload_response(intent)
                if intent:
                    raise UploadIdempotencyConflict()
            raise
        return prepared_upload_response(intent)


class UploadCompleteView(APIView):
    def post(self, request, pk):
        intent = get_object_or_404(
            UploadIntent.objects.select_related('document', 'area__cycle', 'requirement', 'completed_version__document'),
            pk=pk, uploader=request.user)
        if intent.completed_version_id:
            if not can_version(request.user, intent.completed_version):
                raise Http404
            return Response(doc_data(intent.completed_version.document, request.user), status=201)
        if timezone.now() >= intent.expires_at:
            raise UploadIntentExpired()
        direct_upload_scope(request.user, upload_intent_data(intent))

        try:
            uploaded_contents = pending_upload_contents(intent)
            upload = SimpleUploadedFile(intent.original_name, uploaded_contents, content_type=intent.content_type)
            name, content_type, contents, checksum = validate_upload(upload)
        except ValidationError:
            try:
                delete_r2_object(pending_object_key(intent.storage_key))
            except Exception:
                pass
            raise
        fingerprint = direct_upload_fingerprint(
            intent.document_id, upload_intent_data(intent), name, content_type, len(contents), checksum)
        if fingerprint != intent.request_fingerprint:
            try:
                delete_r2_object(pending_object_key(intent.storage_key))
            except Exception:
                pass
            raise UploadIdempotencyConflict()

        published = False
        try:
            with transaction.atomic():
                # PostgreSQL cannot lock the nullable joins on an unfinished intent.
                intent = UploadIntent.objects.select_for_update().get(pk=intent.pk, uploader=request.user)
                if intent.completed_version_id:
                    if not can_version(request.user, intent.completed_version):
                        raise Http404
                    return Response(doc_data(intent.completed_version.document, request.user), status=201)
                if timezone.now() >= intent.expires_at:
                    raise UploadIntentExpired()
                scope_data = upload_intent_data(intent)
                scope = direct_upload_scope(request.user, scope_data)
                lock_active_cycles(scope['area'].cycle_id)
                scope = direct_upload_scope(request.user, scope_data)
                publish_pending_upload(intent)
                published = True
                document = scope['document']
                if document is None:
                    document = Document.objects.create(
                        title=intent.title, category=intent.category, area=scope['area'],
                        custodian=request.user, steward=request.user)
                last = document.versions.order_by('-number').first()
                version = DocumentVersion.objects.create(
                    document=document, number=last.number + 1 if last else 1,
                    storage_key=intent.storage_key, original_name=name, content_type=content_type,
                    size=len(contents), checksum=checksum, uploaded_by=request.user,
                    valid_until=intent.valid_until, idempotency_key=intent.idempotency_key,
                    idempotency_fingerprint=fingerprint if intent.idempotency_key else '')
                intent.completed_version = version
                intent.completed_at = timezone.now()
                intent.save(update_fields=['completed_version', 'completed_at'])
                audit(request.user, document.area, 'version_uploaded', document.title,
                      version=version.id, number=version.number, steward=document.steward_id,
                      override=scope['overridden'],
                      override_reason=intent.override_reason if scope['overridden'] else '')
        except Exception:
            if published:
                try:
                    delete_r2_object(evidence_object_key(intent.storage_key))
                except Exception:
                    pass
            raise
        try:
            delete_r2_object(pending_object_key(intent.storage_key))
        except Exception:
            pass
        return Response(doc_data(document, request.user), status=201)


def upload_idempotency_key(request):
    value = request.headers.get('Idempotency-Key')
    if value is None:
        return None
    try:
        key = UUID(value)
    except (TypeError, ValueError, AttributeError):
        raise ValidationError({'Idempotency-Key': 'Use a UUID value.'})
    if str(key) != value.lower():
        raise ValidationError({'Idempotency-Key': 'Use a UUID value.'})
    return key


def upload_request_fingerprint(document_id, data, name, content_type, size, checksum):
    request_data = {
        'endpoint': 'version' if document_id else 'document',
        'document_id': str(document_id) if document_id else None,
        'valid_until': data['valid_until'].isoformat() if data.get('valid_until') else None,
        'override_reason': data.get('override_reason', ''),
        'file': {'name': name, 'content_type': content_type, 'size': size, 'sha256': checksum},
    }
    if not document_id:
        request_data.update({
            'title': data['title'],
            'area': data['area'],
            'requirement': data['requirement'],
            'category': data['category'],
        })
    serialized = json.dumps(request_data, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    return hashlib.sha256(serialized.encode('utf-8')).hexdigest()


def find_upload_replay(user, key, fingerprint):
    version = DocumentVersion.objects.select_related('document__area').filter(
        uploaded_by=user, idempotency_key=key,
    ).first()
    if version is None:
        return None
    if version.idempotency_fingerprint != fingerprint:
        raise UploadIdempotencyConflict()
    return Response(doc_data(version.document, user), status=201)


class VersionsView(APIView):
    def get(self, request, pk):
        doc = get_object_or_404(documents_for(request.user), pk=pk)
        return Response([version_data(v) for v in doc.versions.all() if can_version(request.user, v)])

    def post(self, request, pk):
        return upload_document(request, pk)


class DownloadView(APIView):
    def get(self, request, pk):
        version = get_object_or_404(DocumentVersion.objects.select_related('document__area'), pk=pk)
        if not can_version(request.user, version):
            raise Http404
        source = verified_file(version)
        source_area = version.document.area
        audit(request.user, source_area, 'version_downloaded', f'version:{pk}',
              version=pk, source_area_id=source_area.id)
        # Historical cross-area mappings can make this exact version available
        # in a recipient area. Record a scoped counterpart for its Coordinator.
        recipient_ids = set(Submission.objects.filter(version=version).values_list(
            'mapping__item__requirement__area_id', flat=True))
        recipient_ids.update(PackageItem.objects.filter(version=version).values_list(
            'mapping__item__requirement__area_id', flat=True))
        for recipient in areas_for(request.user).filter(id__in=recipient_ids).exclude(pk=source_area.pk):
            audit(request.user, recipient, 'version_downloaded', f'version:{pk}',
                  version=pk, source_area_id=source_area.id)
        response = FileResponse(source, as_attachment=True, filename=version.original_name, content_type=version.content_type)
        response['Cache-Control'] = 'private, no-store'
        response['X-Content-Type-Options'] = 'nosniff'
        return response


class PreviewView(APIView):
    def get(self, request, pk):
        version = get_object_or_404(DocumentVersion.objects.select_related('document__area'), pk=pk)
        if not can_version(request.user, version):
            raise Http404
        if version.content_type not in {'application/pdf', 'image/jpeg', 'image/png'}:
            raise Http404('In-browser preview is unavailable for this file type.')
        source = verified_file(version)
        source_area = version.document.area
        audit(request.user, source_area, 'version_viewed', f'version:{pk}',
              version=pk, source_area_id=source_area.id)
        recipient_ids = set(Submission.objects.filter(version=version).values_list(
            'mapping__item__requirement__area_id', flat=True))
        recipient_ids.update(PackageItem.objects.filter(version=version).values_list(
            'package__requirement__area_id', flat=True))
        for recipient in areas_for(request.user).filter(id__in=recipient_ids).exclude(pk=source_area.pk):
            audit(request.user, recipient, 'version_viewed', f'version:{pk}',
                  version=pk, source_area_id=source_area.id)
        response = FileResponse(source, as_attachment=False,
                                filename=version.original_name, content_type=version.content_type)
        response['Cache-Control'] = 'private, no-store'
        response['X-Content-Type-Options'] = 'nosniff'
        response['Content-Security-Policy'] = "frame-ancestors 'self' " + ' '.join(settings.CORS_ALLOWED_ORIGINS)
        response.xframe_options_exempt = True
        return response


class RequirementAssignmentsView(APIView):
    def get(self, request, pk):
        requirement = get_object_or_404(scoped_requirements(request.user), pk=pk)
        if not is_scoped_coordinator(request.user, requirement.area):
            raise PermissionDenied('Only a scoped Coordinator may manage assignments.')
        return Response({'assignments': [assignment_data(a) for a in requirement.user_assignments.filter(active=True).select_related('user')],
                         'candidates': assignment_candidates(requirement)})

    @transaction.atomic
    def post(self, request, pk):
        requirement = get_object_or_404(scoped_requirements(request.user), pk=pk)
        require_area(request.user, requirement.area, ['coordinator'])
        lock_active_cycles(requirement.area.cycle_id)
        requirement = Requirement.objects.select_for_update().get(pk=requirement.pk)
        require_unarchived_requirement(requirement)
        data = payload(RequirementAssignmentInput, request).validated_data
        candidate = get_object_or_404(User.objects.filter(is_active=True), pk=data['user'])
        if candidate.id not in [entry['id'] for entry in assignment_candidates(requirement)]:
            raise ValidationError({'user': 'The assignee must be active and have a Custodian grant in this requirement area and cycle.'})
        if data['replace']:
            removed = list(requirement.user_assignments.select_for_update().filter(active=True).exclude(user=candidate))
            for assignment in removed:
                assignment.active = False
                assignment.save(update_fields=['active', 'updated_at'])
                audit(request.user, requirement.area, 'requirement_assignment_deactivated', requirement.title,
                      assignment=assignment.id, assignee=assignment.user_id, reason=data['reason'])
        assignment, created = RequirementAssignment.objects.select_for_update().get_or_create(
            requirement=requirement, user=candidate,
            defaults={'active': True, 'assigned_by': request.user},
        )
        if not created and assignment.active:
            raise ValidationError({'user': 'This user is already an active assignee.'})
        if not created:
            assignment.active = True
            assignment.assigned_by = request.user
            assignment.save(update_fields=['active', 'assigned_by', 'updated_at'])
        audit(request.user, requirement.area,
              'requirement_reassigned' if data['replace'] else 'requirement_assigned', requirement.title,
              assignment=assignment.id, assignee=candidate.id, replace=data['replace'], reason=data['reason'])
        notify(requirement, [candidate], request.user, 'assigned', f'assignment:{assignment.id}:{assignment.updated_at.isoformat()}')
        return Response(assignment_data(assignment), status=201 if created else 200)


class DocumentStewardshipView(APIView):
    def get(self, request, pk):
        document = get_object_or_404(documents_for(request.user).select_related('area__cycle'), pk=pk)
        if not is_scoped_coordinator(request.user, document.area):
            raise PermissionDenied('Only a scoped Coordinator may delegate document stewardship.')
        candidates = User.objects.filter(is_active=True, assignments__role='custodian',
                                         assignments__cycle=document.area.cycle,
                                         assignments__area=document.area).distinct().order_by('username')
        return Response({'steward_id': document.steward_id,
                         'candidates': [{'id': u.id, 'name': u.get_full_name() or u.username, 'username': u.username} for u in candidates]})

    @transaction.atomic
    def post(self, request, pk):
        document = get_object_or_404(Document.objects.select_for_update().select_related('area__cycle'), pk=pk)
        require_area(request.user, document.area, ['coordinator'])
        lock_active_cycles(document.area.cycle_id)
        data = payload(StewardshipInput, request).validated_data
        candidate = get_object_or_404(User.objects.filter(is_active=True), pk=data['steward'])
        eligible = RoleAssignment.objects.filter(user=candidate, role='custodian', cycle=document.area.cycle,
                                                  area=document.area).exists()
        if not eligible:
            raise ValidationError({'steward': 'The steward must be active and have a Custodian grant in this document area and cycle.'})
        previous = document.steward_id
        document.steward = candidate
        document.save(update_fields=['steward'])
        audit(request.user, document.area, 'document_stewardship_delegated', document.title,
              document=str(document.id), previous_steward=previous, steward=candidate.id, reason=data['reason'])
        return Response(doc_data(document, request.user))


class MappingsView(APIView):
    def get(self, request):
        qs = visible_mappings_for(request.user)
        return Response([mapping_data(m, request.user) for m in qs])

    @transaction.atomic
    def post(self, request):
        data = payload(MappingInput, request).validated_data
        item = get_object_or_404(EvidenceItem.objects.filter(requirement__area__in=areas_for(request.user, WRITE_ROLES)), pk=data['item'])
        doc = get_object_or_404(documents_for(request.user), pk=data['document'])
        require_area(request.user, doc.area, WRITE_ROLES)
        if doc.area_id != item.requirement.area_id or doc.area.cycle_id != item.requirement.area.cycle_id:
            raise ValidationError('Evidence can be mapped only within its owning area and cycle.')
        lock_active_cycles(item.requirement.area.cycle_id)
        if certification_is_open(item.requirement):
            raise ValidationError('Reopen the requirement before changing supporting evidence.')
        requirement_override = require_assignee_or_coordinator_override(
            request.user, item.requirement, data.get('override_reason'), 'mapping')
        stewardship_override = require_document_steward_or_coordinator_override(
            request.user, doc, data.get('override_reason'), 'mapping')
        if not doc.versions.exists():
            raise ValidationError('A document needs an uploaded version before mapping.')
        mapping, created = EvidenceMapping.objects.get_or_create(item=item, document=doc, defaults={'created_by': request.user})
        if created:
            audit(request.user, item.requirement.area, 'evidence_mapped', doc.title, mapping=mapping.id, item=item.id,
                  override=requirement_override or stewardship_override,
                  override_reason=data.get('override_reason', '') if requirement_override or stewardship_override else '')
        return Response(mapping_data(mapping, request.user), status=201 if created else 200)


class SubmissionsView(APIView):
    def get(self, request):
        qs = visible_submissions_for(request.user).select_related(
            'mapping__item__requirement__area__cycle', 'mapping__document', 'version', 'submitted_by', 'decision__reviewer')
        if query_id(request, 'cycle'):
            qs = qs.filter(mapping__item__requirement__area__cycle_id=request.query_params['cycle'])
        return Response([submission_data(s, request.user) for s in qs])

    @transaction.atomic
    def post(self, request):
        data = payload(SubmitInput, request).validated_data
        mapping = get_object_or_404(EvidenceMapping.objects.filter(item__requirement__area__in=areas_for(request.user, WRITE_ROLES)), pk=data['mapping'])
        require_area(request.user, mapping.document.area, WRITE_ROLES)
        if mapping.document.area_id != mapping.item.requirement.area_id or mapping.document.area.cycle_id != mapping.item.requirement.area.cycle_id:
            raise ValidationError('Evidence can be submitted only within its owning area and cycle.')
        lock_active_cycles(mapping.item.requirement.area.cycle_id)
        if mapping.item.requirement.packages.exists():
            raise ValidationError('This requirement has package history and cannot use item-level submissions.')
        if certification_is_open(mapping.item.requirement):
            raise ValidationError('Reopen the requirement before replacing supporting evidence.')
        mapping = EvidenceMapping.objects.select_for_update().get(pk=mapping.pk)
        requirement_override = require_assignee_or_coordinator_override(
            request.user, mapping.item.requirement, data.get('override_reason'), 'submission')
        stewardship_override = require_document_steward_or_coordinator_override(
            request.user, mapping.document, data.get('override_reason'), 'submission')
        version = get_object_or_404(DocumentVersion, pk=data['version'], document=mapping.document)
        if not can_version(request.user, version):
            raise PermissionDenied()
        if mapping.submissions.filter(version=version).exists():
            raise ValidationError('This version has already been submitted. Upload a new version for resubmission.')
        latest = mapping.submissions.first()
        if latest and latest.version.number >= version.number:
            raise ValidationError('A replacement must be a newer version.')
        if version.valid_until and version.valid_until < timezone.localdate():
            raise ValidationError('Expired evidence cannot be submitted.')
        sub = Submission.objects.create(mapping=mapping, version=version, submitted_by=request.user,
            criteria_revision=mapping.item.requirement.criteria_revision)
        audit(request.user, mapping.item.requirement.area, 'evidence_submitted', mapping.document.title, submission=sub.id,
              version=version.id, override=requirement_override or stewardship_override,
              override_reason=data.get('override_reason', '') if requirement_override or stewardship_override else '')
        notify_reviewers(mapping.item.requirement, request.user, f'submission:{sub.pk}:submitted', submission=sub)
        return Response(submission_data(sub, request.user), status=201)


class ReviewsView(APIView):
    def get(self, request):
        qs = ReviewDecision.objects.filter(submission__in=visible_submissions_for(request.user))
        return Response(list(qs.values('id', 'submission_id', 'outcome', 'comment', 'created_at')))

    @transaction.atomic
    def post(self, request):
        data = payload(ReviewInput, request).validated_data
        sub = get_object_or_404(Submission.objects.filter(mapping__item__requirement__area__in=areas_for(request.user, REVIEW_ROLES)), pk=data['submission'])
        area = sub.mapping.item.requirement.area
        lock_active_cycles(area.cycle_id)
        require_unarchived_requirement(sub.mapping.item.requirement)
        if certification_is_open(sub.mapping.item.requirement):
            raise ValidationError('Reopen the requirement before reviewing changed supporting evidence.')
        EvidenceMapping.objects.select_for_update().get(pk=sub.mapping_id)
        sub = Submission.objects.select_for_update().select_related('version').get(pk=sub.pk)
        if submission_state(sub) == 'outdated':
            raise ValidationError('This submission uses outdated criteria. Submit a new version after the criteria revision.')
        if sub.version.uploaded_by_id == request.user.id or sub.submitted_by_id == request.user.id:
            raise PermissionDenied('You cannot review your own upload or submission.')
        if sub.mapping.submissions.first().id != sub.id or ReviewDecision.objects.filter(submission=sub).exists():
            raise ValidationError('This submission has already been reviewed or superseded. Refresh the page.')
        if data['outcome'] == 'approved' and sub.version.valid_until and sub.version.valid_until < timezone.localdate():
            raise ValidationError('Expired evidence cannot be approved.')
        requirement = sub.mapping.item.requirement
        previous_status = requirement_result(with_evidence(Requirement.objects).get(pk=requirement.pk))['status']
        decision = ReviewDecision.objects.create(submission=sub, reviewer=request.user, outcome=data['outcome'], comment=data['comment'])
        audit(request.user, area, data['outcome'], sub.mapping.document.title, submission=sub.id, version=sub.version_id, comment=data['comment'])
        notify(requirement, [sub.submitted_by], request.user, 'review_decided', f'review:{decision.pk}', submission=sub)
        notify_if_ready(requirement, request.user, f'review:{decision.pk}:ready', previous_status)
        return Response(submission_data(Submission.objects.get(pk=sub.pk), request.user), status=201)


def validated_package_items(user, requirement, entries, override_reason):
    if len(entries) != len({entry['mapping'] for entry in entries}) or len(entries) != len({entry['version'] for entry in entries}):
        raise ValidationError({'items': 'Choose each mapping and version at most once.'})
    result = []
    for entry in entries:
        mapping = get_object_or_404(EvidenceMapping.objects.select_related('item', 'document'),
                                    pk=entry['mapping'], item__requirement=requirement)
        if mapping.document.area_id != requirement.area_id:
            raise ValidationError({'items': 'Package evidence must belong to the requirement area and cycle.'})
        version = get_object_or_404(DocumentVersion, pk=entry['version'], document=mapping.document)
        if not can_version(user, version):
            raise PermissionDenied('The selected version is not visible in your scope.')
        require_document_steward_or_coordinator_override(user, mapping.document, override_reason, 'package evidence selection')
        if version.valid_until and version.valid_until < timezone.localdate():
            raise ValidationError({'items': 'Expired versions cannot be submitted in a package.'})
        result.append((mapping, version, entry.get('note', '')))
    return result


class PackagesView(APIView):
    def get(self, request, pk=None):
        qs = visible_packages_for(request.user).select_related('requirement__area__cycle', 'owner', 'decision__reviewer').prefetch_related(
            'items__mapping__item', 'items__mapping__document', 'items__version')
        if pk is not None:
            return Response(package_data(get_object_or_404(qs, pk=pk), request.user))
        if query_id(request, 'requirement'):
            qs = qs.filter(requirement_id=request.query_params['requirement'])
        if query_id(request, 'cycle'):
            qs = qs.filter(requirement__area__cycle_id=request.query_params['cycle'])
        return Response([package_data(package, request.user) for package in qs.order_by('-id')])

    @transaction.atomic
    def post(self, request, pk=None):
        if pk is not None:
            raise MethodNotAllowed('POST')
        data = payload(PackageDraftInput, request).validated_data
        if 'requirement' not in data:
            raise ValidationError({'requirement': 'Select a requirement.'})
        requirement = get_object_or_404(Requirement.objects.select_related('area__cycle').filter(
            area__in=areas_for(request.user, WRITE_ROLES)), pk=data['requirement'])
        lock_active_cycles(requirement.area.cycle_id)
        requirement = Requirement.objects.select_for_update().get(pk=requirement.pk)
        override = require_assignee_or_coordinator_override(request.user, requirement, data.get('override_reason'), 'package draft')
        selections = validated_package_items(request.user, requirement, data.get('items', []), data.get('override_reason'))
        number = (requirement.packages.order_by('-number').first().number + 1) if requirement.packages.exists() else 1
        package = PackageAttempt.objects.create(requirement=requirement, number=number, owner=request.user,
                                                notes=data.get('notes', ''))
        for mapping, version, note in selections:
            PackageItem.objects.create(package=package, mapping=mapping, version=version, note=note)
        if requirement.legacy_submission_mode:
            requirement.legacy_submission_mode = False
            requirement.save(update_fields=['legacy_submission_mode'])
        audit(request.user, requirement.area, 'package_draft_created', requirement.title,
              package=package.id, attempt=number, override=override, override_reason=data.get('override_reason', '') if override else '')
        return Response(package_data(package, request.user), status=201)

    @transaction.atomic
    def patch(self, request, pk=None):
        if pk is None:
            raise MethodNotAllowed('PATCH')
        package = get_object_or_404(visible_packages_for(request.user), pk=pk)
        lock_active_cycles(package.requirement.area.cycle_id)
        package = PackageAttempt.objects.select_for_update().select_related('requirement__area').get(pk=pk)
        if package.status != 'draft' or package.owner_id != request.user.id:
            raise PermissionDenied('Only the draft owner may edit it.')
        data = payload(PackageDraftInput, request).validated_data
        if 'requirement' in data and data['requirement'] != package.requirement_id:
            raise ValidationError('A package cannot move to another requirement.')
        require_assignee_or_coordinator_override(request.user, package.requirement, data.get('override_reason'), 'package edit')
        if 'items' in data:
            selections = validated_package_items(request.user, package.requirement, data['items'], data.get('override_reason'))
            for entry in package.items.all():
                entry.delete()
            for mapping, version, note in selections:
                PackageItem.objects.create(package=package, mapping=mapping, version=version, note=note)
        if 'notes' in data:
            package.notes = data['notes']
            package.save(update_fields=['notes'])
        audit(request.user, package.requirement.area, 'package_draft_edited', package.requirement.title, package=package.id)
        return Response(package_data(package, request.user))

    @transaction.atomic
    def delete(self, request, pk=None):
        if pk is None:
            raise MethodNotAllowed('DELETE')
        package = get_object_or_404(visible_packages_for(request.user), pk=pk)
        lock_active_cycles(package.requirement.area.cycle_id)
        package = PackageAttempt.objects.select_for_update().get(pk=pk)
        require_unarchived_requirement(package.requirement)
        if package.status != 'draft' or package.owner_id != request.user.id:
            raise PermissionDenied('Only the owner may delete an unsubmitted draft.')
        for entry in package.items.all():
            entry.delete()
        requirement = package.requirement
        number = package.number
        package.delete()
        audit(request.user, requirement.area, 'package_draft_deleted', requirement.title, attempt=number)
        return Response(status=204)


class PackageSubmitView(APIView):
    @transaction.atomic
    def post(self, request, pk):
        package = get_object_or_404(visible_packages_for(request.user), pk=pk)
        lock_active_cycles(package.requirement.area.cycle_id)
        package = PackageAttempt.objects.select_for_update().select_related('requirement__area__cycle').get(pk=pk)
        if package.status != 'draft' or package.owner_id != request.user.id:
            raise PermissionDenied('Only the draft owner may submit it.')
        data = payload(PackageActionInput, request).validated_data
        requirement = package.requirement
        require_assignee_or_coordinator_override(request.user, requirement, data.get('override_reason'), 'package submission')
        if certification_is_open(requirement):
            raise ValidationError('Reopen the requirement before submitting changed supporting evidence.')
        if requirement.packages.filter(status='submitted').exclude(pk=package.pk).exists():
            raise ValidationError('Another package is awaiting review for this requirement.')
        if any(not hasattr(submission, 'decision') for mapping in EvidenceMapping.objects.filter(item__requirement=requirement)
               for submission in mapping.submissions.all()[:1]):
            raise ValidationError('Resolve the legacy item-level pending review before submitting a package.')
        entries = list(package.items.select_related('mapping__item', 'mapping__document', 'version'))
        if not entries:
            raise ValidationError({'items': 'A package needs at least one pinned evidence version.'})
        validated_package_items(request.user, requirement,
            [{'mapping': entry.mapping_id, 'version': entry.version_id, 'note': entry.note} for entry in entries], data.get('override_reason'))
        for entry in entries:
            entry.snapshot = package_item_snapshot(entry)
            entry.save(update_fields=['snapshot'])
        package.criteria_revision = requirement.criteria_revision
        package.criteria_snapshot = criteria_snapshot(requirement)
        package.submitted_at = timezone.now()
        package.status = 'submitted'
        package.save(update_fields=['criteria_revision', 'criteria_snapshot', 'submitted_at', 'status'])
        audit(request.user, requirement.area, 'package_submitted', requirement.title, package=package.id, attempt=package.number)
        notify_reviewers(requirement, request.user, f'package:{package.pk}:submitted', package=package)
        return Response(package_data(package, request.user))


class PackageWithdrawView(APIView):
    @transaction.atomic
    def post(self, request, pk):
        package = get_object_or_404(visible_packages_for(request.user), pk=pk)
        lock_active_cycles(package.requirement.area.cycle_id)
        package = PackageAttempt.objects.select_for_update().get(pk=pk)
        require_unarchived_requirement(package.requirement)
        data = payload(PackageActionInput, request).validated_data
        if package.status != 'submitted' or package.owner_id != request.user.id:
            raise PermissionDenied('Only the submitter may withdraw a package before review.')
        if not data['confirm']:
            raise ValidationError({'confirm': 'Confirm withdrawal of this submitted attempt.'})
        previous_status = requirement_result(with_evidence(Requirement.objects).get(pk=package.requirement_id))['status']
        package.status = 'withdrawn'
        package.withdrawal_reason = data.get('reason', '')
        package.resolved_at = timezone.now()
        package.save(update_fields=['status', 'withdrawal_reason', 'resolved_at'])
        audit(request.user, package.requirement.area, 'package_withdrawn', package.requirement.title,
              package=package.id, reason=package.withdrawal_reason)
        notify_if_ready(package.requirement, request.user, f'package:{package.pk}:withdrawn:ready', previous_status)
        return Response(package_data(package, request.user))


class PackageReviewView(APIView):
    @transaction.atomic
    def post(self, request, pk):
        package = get_object_or_404(PackageAttempt.objects.filter(requirement__area__in=areas_for(request.user, REVIEW_ROLES)), pk=pk)
        lock_active_cycles(package.requirement.area.cycle_id)
        package = PackageAttempt.objects.select_for_update().select_related('requirement__area__cycle').get(pk=pk)
        require_unarchived_requirement(package.requirement)
        data = payload(PackageReviewInput, request).validated_data
        if package.status != 'submitted':
            raise ValidationError('This package is no longer awaiting review. Refresh the page.')
        if certification_is_open(package.requirement):
            raise ValidationError('Reopen the requirement before reviewing changed supporting evidence.')
        entries = list(package.items.select_related('version', 'mapping__item', 'mapping__document'))
        if package.owner_id == request.user.id or any(entry.version.uploaded_by_id == request.user.id for entry in entries):
            raise PermissionDenied('You cannot review your own package or an upload in it.')
        if data['outcome'] == 'approved':
            if package.criteria_revision != package.requirement.criteria_revision:
                raise ValidationError('Outdated criteria require a revision request and a new attempt.')
            required = set(package.requirement.items.filter(mandatory=True).values_list('id', flat=True))
            if not required.issubset({entry.mapping.item_id for entry in entries}):
                raise ValidationError('Missing mandatory evidence requires a revision request.')
            if any(entry.version.valid_until and entry.version.valid_until < timezone.localdate() for entry in entries):
                raise ValidationError('Expired evidence cannot be approved.')
        previous_status = requirement_result(with_evidence(Requirement.objects).get(pk=package.requirement_id))['status']
        package.status = data['outcome']
        package.resolved_at = timezone.now()
        package.save(update_fields=['status', 'resolved_at'])
        decision = PackageDecision.objects.create(package=package, reviewer=request.user,
                                       outcome=data['outcome'], comment=data.get('comment', ''))
        audit(request.user, package.requirement.area, 'package_' + data['outcome'], package.requirement.title,
              package=package.id, comment=data.get('comment', ''))
        notify(package.requirement, [package.owner], request.user, 'review_decided', f'package_review:{decision.pk}', package=package)
        notify_if_ready(package.requirement, request.user, f'package_review:{decision.pk}:ready', previous_status)
        return Response(package_data(package, request.user), status=201)


class PackageResubmitView(APIView):
    @transaction.atomic
    def post(self, request, pk):
        source = get_object_or_404(visible_packages_for(request.user), pk=pk)
        lock_active_cycles(source.requirement.area.cycle_id)
        requirement = Requirement.objects.select_for_update().get(pk=source.requirement_id)
        data = payload(PackageActionInput, request).validated_data
        if source.status not in ('approved', 'revisions_requested', 'withdrawn'):
            raise ValidationError('Only a terminal attempt can seed a new draft.')
        require_assignee_or_coordinator_override(request.user, requirement, data.get('override_reason'), 'package resubmission')
        number = requirement.packages.order_by('-number').first().number + 1
        package = PackageAttempt.objects.create(requirement=requirement, number=number, owner=request.user,
                                                source_attempt=source, notes=source.notes)
        if data['copy_items']:
            validated_package_items(request.user, requirement,
                [{'mapping': entry.mapping_id, 'version': entry.version_id, 'note': entry.note}
                 for entry in source.items.all()], data.get('override_reason'))
            for entry in source.items.all():
                PackageItem.objects.create(package=package, mapping=entry.mapping, version=entry.version, note=entry.note)
        audit(request.user, requirement.area, 'package_resubmission_draft_created', requirement.title,
              package=package.id, source_attempt=source.id)
        return Response(package_data(package, request.user), status=201)


class RequirementCertificationsView(APIView):
    def get(self, request, pk):
        requirement = get_object_or_404(scoped_requirements(request.user), pk=pk)
        return Response([certification_data(certification) for certification in requirement.certifications.all()])

    @transaction.atomic
    def post(self, request, pk):
        requirement = get_object_or_404(scoped_requirements(request.user), pk=pk)
        require_area(request.user, requirement.area, ['coordinator'])
        lock_active_cycles(requirement.area.cycle_id)
        requirement = with_evidence(Requirement.objects.select_for_update()).get(pk=requirement.pk)
        require_unarchived_requirement(requirement)
        data = payload(CertificationInput, request).validated_data
        result = requirement_result(requirement)
        latest = result['latest_certification']
        if data['outcome'] == 'complete':
            if result['status'] != 'ready_for_completion_review':
                raise ValidationError('Only a requirement with all mandatory evidence approved can be completed.')
            if requirement.packages.exists():
                selected_ids = data.get('packages')
                if data.get('submissions') or not selected_ids or len(selected_ids) != len(set(selected_ids)):
                    raise ValidationError({'packages': 'Select distinct approved package attempts deliberately.'})
                candidates = {p.id: p for p in requirement.packages.all() if package_is_ready(p, requirement)}
                if any(pid not in candidates for pid in selected_ids):
                    raise ValidationError({'packages': 'Every selection must be an approved, current package for this requirement.'})
                mandatory = {i.id for i in requirement.items.all() if i.mandatory}
                selected_items = {entry.mapping.item_id for pid in selected_ids for entry in candidates[pid].items.all()}
                if not mandatory.issubset(selected_items):
                    raise ValidationError({'packages': 'Selected packages must cover every mandatory item.'})
            else:
                selected_ids = data.get('submissions')
                if data.get('packages') or not selected_ids or len(selected_ids) != len(set(selected_ids)):
                    raise ValidationError({'submissions': 'Select distinct approved submissions deliberately.'})
                candidates = {s['submission']: s for s in req_data(requirement, request.user, True)['certification_candidates']}
                if any(sid not in candidates for sid in selected_ids):
                    raise ValidationError({'submissions': 'Every selection must be a current, approved, unexpired submission for this requirement.'})
                mandatory = {i.id for i in requirement.items.all() if i.mandatory}
                if not mandatory.issubset({candidates[sid]['item'] for sid in selected_ids}):
                    raise ValidationError({'submissions': 'Select approved evidence for every mandatory item.'})
            action = 'requirement_completed'
        else:
            if not latest or latest.outcome != 'complete':
                raise ValidationError('Only a completed requirement can be reopened.')
            if data.get('submissions') or data.get('packages'):
                raise ValidationError('Reopening does not select evidence.')
            action = 'requirement_reopened'
        certification = RequirementCertification.objects.create(
            requirement=requirement, coordinator=request.user, outcome=data['outcome'], rationale=data['rationale'],
            criteria_snapshot=criteria_snapshot(requirement) if data['outcome'] == 'complete' else None)
        if data['outcome'] == 'complete':
            if requirement.packages.exists():
                for pid in selected_ids:
                    package = candidates[pid]
                    CertificationPackage.objects.create(certification=certification, package=package,
                        snapshot={'package': package.id, 'attempt': package.number, 'owner': package.owner_id,
                                  'criteria_revision': package.criteria_revision,
                                  'items': [entry.snapshot for entry in package.items.all()]})
            else:
                for sid in selected_ids:
                    CertificationEvidence.objects.create(certification=certification, submission_id=sid,
                        snapshot=candidates[sid])
        audit(request.user, requirement.area, action, requirement.title,
              certification=certification.id, rationale=certification.rationale)
        assignees = User.objects.filter(is_active=True, requirement_assignments__requirement=requirement,
                                        requirement_assignments__active=True).distinct()
        notify(requirement, assignees, request.user, action, f'certification:{certification.pk}')
        notify_if_ready(requirement, request.user, f'certification:{certification.pk}:ready', result['status'])
        requirement = with_evidence(Requirement.objects).get(pk=requirement.pk)
        return Response({'certification': certification_data(certification), 'requirement': req_data(requirement, request.user, True)}, status=201)


class ComplianceView(APIView):
    def get(self, request):
        qs = scoped_requirements(request.user)
        if query_id(request, 'cycle'):
            qs = qs.filter(area__cycle_id=request.query_params['cycle'])
        return Response({**summary(qs), 'calculated_at': timezone.now(), 'scope': 'Your authorized areas'})


REPORT_STATUSES = {'complete', 'for_verification', 'needs_revision', 'ready_for_completion_review', 'in_progress', 'missing', 'draft', 'excluded'}
REPORT_SORTS = {'newest', 'area', 'code', 'requirement', 'responsible', 'evidence', 'status', 'deadline'}
REPORT_STATUS_LABELS = {
    'complete': 'Complete', 'for_verification': 'For Verification', 'needs_revision': 'Needs Revision',
    'ready_for_completion_review': 'Ready for Completion Review', 'in_progress': 'In Progress',
    'missing': 'Missing Evidence', 'draft': 'Draft', 'excluded': 'Not Applicable',
}


def report_sort_key(entry, field):
    requirement, result = entry
    values = {
        'newest': requirement.id, 'area': requirement.area.title, 'code': requirement.code,
        'requirement': requirement.title, 'responsible': requirement.responsible,
        'evidence': result['approved_items'] / result['required_items'] if result['required_items'] else 0,
        'status': REPORT_STATUS_LABELS.get(result['status'], result['status']),
        'deadline': requirement.deadline,
    }
    value = values[field]
    return value.casefold() if isinstance(value, str) else value


def report_rows(request):
    cycle_id = query_id(request, 'cycle')
    area_id = query_id(request, 'area')
    requested_status = request.query_params.get('status', '')
    requested_overdue = request.query_params.get('overdue', '')
    requested_archived = request.query_params.get('archived', '')
    sort = request.query_params.get('sort', 'newest')
    direction = request.query_params.get('direction', 'desc')
    if sort not in REPORT_SORTS:
        raise ValidationError({'sort': 'Choose a valid report column.'})
    if direction not in ('asc', 'desc'):
        raise ValidationError({'direction': 'Use asc or desc.'})
    if requested_status and requested_status not in REPORT_STATUSES:
        raise ValidationError({'status': 'Choose a valid requirement status.'})
    if requested_overdue not in ('', '1'):
        raise ValidationError({'overdue': 'Use 1 to show overdue requirements.'})
    if requested_archived not in ('', '1'):
        raise ValidationError({'archived': 'Use 1 to show archived records.'})
    authorized = areas_for(request.user)
    if cycle_id:
        authorized = authorized.filter(cycle_id=cycle_id)
        cycle = get_object_or_404(Cycle.objects.filter(areas__in=authorized).distinct(), pk=cycle_id)
    else:
        cycle = None
    scope_areas = list(authorized.order_by('cycle_id', 'code', 'id').values('id', 'cycle_id', 'code', 'title'))
    if area_id and not any(str(area['id']) == area_id for area in scope_areas):
        raise Http404
    qs = scoped_requirements(request.user)
    if cycle_id:
        qs = qs.filter(area__cycle_id=cycle_id)
    if area_id:
        qs = qs.filter(area_id=area_id)
    population = list(qs.filter(archived_at__isnull=True, area__archived_at__isnull=True, area__cycle__archived_at__isnull=True).order_by('area__title', 'code'))
    row_source = qs.filter(Q(archived_at__isnull=False) | Q(area__archived_at__isnull=False) | Q(area__cycle__archived_at__isnull=False)) if requested_archived else population
    rows = []
    for requirement in row_source:
        result = requirement_result(requirement)
        if requested_status and result['status'] != requested_status:
            continue
        if requested_overdue and not result['overdue']:
            continue
        rows.append((requirement, result))
    rows.sort(key=lambda entry: entry[0].id, reverse=True)
    nonnull = [entry for entry in rows if report_sort_key(entry, sort) is not None]
    nulls = [entry for entry in rows if report_sort_key(entry, sort) is None]
    rows = sorted(nonnull, key=lambda entry: report_sort_key(entry, sort), reverse=direction == 'desc') + nulls
    return cycle, scope_areas, area_id, requested_status, bool(requested_overdue), bool(requested_archived), population, rows


def report_data(request):
    cycle, scope_areas, area_id, requested_status, requested_overdue, requested_archived, population, rows = report_rows(request)
    readiness = summary(population)
    return {
        **readiness,
        'numerator': readiness['complete'], 'denominator': readiness['total'],
        'filtered_row_count': len(rows),
        'population_label': ('Readiness for all active applicable requirements in the selected authorized area; '
                             'status, overdue and archive filters change rows only.' if area_id else
                             'Readiness for all active applicable requirements in the selected authorized cycle; '
                             'status, overdue and archive filters change rows only.' if cycle else
                             'Readiness for all active applicable requirements across authorized cycles; '
                             'status, overdue and archive filters change rows only.'),
        'calculated_at': timezone.now(),
        'timezone': settings.TIME_ZONE,
        'scope': 'Your authorized areas',
        'authorized_areas': scope_areas,
        'cycle': {'id': cycle.id, 'title': cycle.title, 'instrument': cycle.instrument} if cycle else None,
        'selected_filters': {'cycle_id': cycle.id if cycle else None,
                             'area_id': int(area_id) if area_id else None,
                             'area': next((area['title'] for area in scope_areas if str(area['id']) == area_id), None),
                             'status': requested_status or None, 'overdue': requested_overdue, 'archived': requested_archived},
        'rows': [{'id': requirement.id, 'code': requirement.code, 'title': requirement.title,
                  'area': requirement.area.title, 'responsible': requirement.responsible,
                  'deadline': requirement.deadline, 'status': result['status'], 'overdue': result['overdue'],
                   'archived': bool(requirement.archived_at or requirement.area.archived_at or requirement.area.cycle.archived_at),
                  'approved_items': result['approved_items'], 'required_items': result['required_items']}
                 for requirement, result in rows],
    }


def csv_cell(value):
    value = '' if value is None else str(value)
    return "'" + value if value.startswith(('=', '+', '-', '@', '\t', '\r')) else value


class ComplianceReportView(APIView):
    def get(self, request):
        data = report_data(request)
        if request.query_params.get('download') != 'csv':
            return Response(data)
        response = HttpResponse(content_type='text/csv; charset=utf-8')
        response['Content-Disposition'] = 'attachment; filename="mc-accreditation-compliance.csv"'
        writer = csv.writer(response)
        writer.writerow(['MC Accreditation Hub compliance report'])
        metadata = [
            ('Cycle ID', data['cycle']['id'] if data['cycle'] else 'All authorized cycles'),
            ('Cycle', data['cycle']['title'] if data['cycle'] else 'All authorized cycles'),
            ('Instrument', data['cycle']['instrument'] if data['cycle'] else 'Multiple cycles'),
            ('Authorized scope', data['scope']),
            ('Authorized areas', '; '.join(f"{a['cycle_id']}:{a['code']} {a['title']}" for a in data['authorized_areas'])),
            ('Area filter ID', data['selected_filters']['area_id'] or 'All authorized areas'),
            ('Area filter', data['selected_filters']['area'] or 'All authorized areas'),
            ('Status filter', data['selected_filters']['status'] or 'All statuses'),
            ('Overdue filter', 'Overdue only' if data['selected_filters']['overdue'] else 'All deadlines'),
            ('Archive view', 'Archived records' if data['selected_filters']['archived'] else 'Current records'),
            ('Overdue count (population)', data['overdue_count']),
            ('Readiness population', data['population_label']),
            ('Numerator (complete)', data['numerator']),
            ('Denominator (active applicable)', data['denominator']),
            ('Excluded (active not applicable)', data['excluded']),
            ('Readiness percentage', 'N/A' if data['percentage'] is None else data['percentage']),
            ('Filtered row count', data['filtered_row_count']),
            ('Formula', data['formula']),
            ('Formula version', data['formula_version']),
            ('Calculated at', data['calculated_at'].isoformat()),
            ('Timezone', data['timezone']),
        ]
        for label, value in metadata:
            writer.writerow([csv_cell(label), csv_cell(value)])
        writer.writerow([])
        writer.writerow(['Area', 'Code', 'Requirement', 'Responsible', 'Deadline', 'Approved evidence', 'Status', 'Overdue', 'Archived'])
        for row in data['rows']:
            writer.writerow([csv_cell(row['area']), csv_cell(row['code']), csv_cell(row['title']),
                             csv_cell(row['responsible']), row['deadline'] or '',
                             f"{row['approved_items']}/{row['required_items']}", row['status'], 'Yes' if row['overdue'] else 'No', 'Yes' if row['archived'] else 'No'])
        return response


class SearchView(APIView):
    def get(self, request):
        term = query_text(request)
        if not term:
            raise ValidationError({'q': 'Enter a search term.'})
        kind = request.query_params.get('kind', 'both')
        if kind not in ('both', 'requirements', 'documents'):
            raise ValidationError({'kind': 'Use both, requirements, or documents.'})
        requirement_after = query_id(request, 'requirements_after')
        document_after = request.query_params.get('documents_after')
        if document_after is not None:
            try:
                document_after = UUID(document_after)
            except (ValueError, AttributeError):
                raise ValidationError({'documents_after': 'Use a valid document cursor.'})
        cycle_id = query_id(request, 'cycle')
        requirement_qs = scoped_requirements(request.user).filter(archived_at__isnull=True, area__archived_at__isnull=True, area__cycle__archived_at__isnull=True)
        document_qs = documents_for(request.user).select_related('area', 'area__cycle')
        if cycle_id:
            requirement_qs = requirement_qs.filter(area__cycle_id=cycle_id)
            document_qs = document_qs.filter(
                Q(area__cycle_id=cycle_id) |
                Q(versions__in=visible_versions_for(request.user).filter(
                    submissions__mapping__item__requirement__area__cycle_id=cycle_id))
            ).distinct()
        requirement_qs = requirement_qs.filter(
            Q(code__icontains=term) | Q(title__icontains=term) | Q(description__icontains=term) |
            Q(responsible__icontains=term) | Q(area__title__icontains=term))
        if requirement_after:
            requirement_qs = requirement_qs.filter(pk__gt=requirement_after)
        visible_filename_versions = visible_versions_for(request.user).filter(original_name__icontains=term)
        document_qs = document_qs.filter(
            Q(title__icontains=term) | Q(category__icontains=term) | Q(area__title__icontains=term) |
            Q(custodian__first_name__icontains=term) | Q(custodian__last_name__icontains=term) |
            Q(versions__in=visible_filename_versions)).distinct()
        if document_after:
            document_qs = document_qs.filter(pk__gt=document_after)
        requirements = list(requirement_qs.order_by('pk')[:51]) if kind != 'documents' else []
        documents = list(document_qs.order_by('pk')[:51]) if kind != 'requirements' else []
        next_requirements = requirements[49].pk if len(requirements) > 50 else None
        next_documents = str(documents[49].pk) if len(documents) > 50 else None
        return Response({
            'requirements': [{'id': req.id, 'code': req.code, 'title': req.title, 'area': req.area.title,
                              'status': requirement_result(req)['status']} for req in requirements[:50]],
            'documents': [{'id': str(doc.id), 'title': doc.title, 'category': doc.category,
                           'area': doc.area.title} for doc in documents[:50]],
            'next_requirements': next_requirements,
            'next_documents': next_documents,
        })


class AuditView(APIView):
    def get(self, request):
        kind = request.query_params.get('kind', 'academic')
        audit_events = AuditEvent.objects.annotate(
            detail_area_id=KeyTextTransform('area_id', 'detail'),
            detail_cycle_id=KeyTextTransform('cycle_id', 'detail'),
        )
        if kind == 'security':
            if not request.user.has_perm('hub.view_security_audit'):
                raise PermissionDenied('Security audit access is required.')
            qs = audit_events.filter(area__isnull=True).exclude(
                action__in=['area_created', 'area_updated', 'area_deleted'])
        elif kind == 'academic':
            managed_areas = areas_for(request.user, ['coordinator'])
            scoped_cycles = list(request.user.assignments.filter(
                role='coordinator', area__isnull=True).values_list('cycle_id', flat=True))
            qs = audit_events.filter(
                Q(area__in=managed_areas) |
                Q(area__isnull=True, detail_area_id__in=[str(area_id) for area_id in managed_areas.values_list('id', flat=True)]) |
                Q(area__isnull=True, detail_area_id__isnull=False,
                  detail_cycle_id__in=[str(cycle_id) for cycle_id in scoped_cycles])
            )
        else:
            raise ValidationError({'kind': 'Use academic or security.'})
        qs = qs.select_related('actor', 'area')
        if query_id(request, 'cycle'):
            qs = qs.filter(Q(area__cycle_id=request.query_params['cycle']) |
                           Q(area__isnull=True, detail_cycle_id=request.query_params['cycle']))
        if query_id(request, 'area'):
            qs = qs.filter(Q(area_id=request.query_params['area']) |
                           Q(area__isnull=True, detail_area_id=request.query_params['area']))
        if query_id(request, 'actor'):
            qs = qs.filter(actor_id=request.query_params['actor'])
        from_date = request.query_params.get('from_date', '')
        to_date = request.query_params.get('to_date', '')
        if from_date:
            try:
                parsed_from = parse_date(from_date)
            except ValueError:
                parsed_from = None
            if parsed_from is None:
                raise ValidationError({'from_date': 'Use a valid date in YYYY-MM-DD format.'})
            qs = qs.filter(created_at__date__gte=parsed_from)
        if to_date:
            try:
                parsed_to = parse_date(to_date)
            except ValueError:
                parsed_to = None
            if parsed_to is None:
                raise ValidationError({'to_date': 'Use a valid date in YYYY-MM-DD format.'})
            qs = qs.filter(created_at__date__lte=parsed_to)
        if from_date and to_date and parsed_from > parsed_to:
            raise ValidationError({'to_date': 'End date must be on or after the start date.'})
        sort = request.query_params.get('sort')
        direction = request.query_params.get('direction', 'desc')
        if sort is not None and sort not in ('newest', 'actor', 'action', 'record', 'scope', 'date'):
            raise ValidationError({'sort': 'Choose a valid audit column.'})
        if direction not in ('asc', 'desc'):
            raise ValidationError({'direction': 'Use asc or desc.'})
        if sort is None and query_id(request, 'before'):
            qs = qs.filter(pk__lt=request.query_params['before'])
        elif sort is not None and request.query_params.get('before'):
            raise ValidationError({'before': 'Use the sort cursor for ordered audit results.'})
        term = query_text(request, 'search')
        if term:
            qs = qs.annotate(actor_display_name=Trim(Concat(
                F('actor__first_name'), Value(' '), F('actor__last_name'))))
            qs = qs.filter(Q(record__icontains=term) | Q(action__icontains=term) |
                           Q(actor_display_name__icontains=term) |
                           Q(actor__username__icontains=term))
        action = request.query_params.get('action', '')
        if action:
            if len(action) > 80:
                raise ValidationError({'action': 'Use 80 characters or fewer.'})
            action_term = '_'.join(action.replace('_', ' ').split())
            qs = qs.filter(action__icontains=action_term)
        raw_limit = request.query_params.get('limit', '50')
        if not raw_limit.isdigit() or not 1 <= int(raw_limit) <= 100:
            raise ValidationError({'limit': 'Use a page size from 1 to 100.'})
        limit = int(raw_limit)
        if sort is None:
            page = list(qs.order_by('-id')[:limit + 1])
            more = len(page) > limit
            page = page[:limit]
            next_cursor = None
            next_before = page[-1].id if more else None
        else:
            signature_params = {key: request.query_params.get(key, '') for key in
                                ('kind', 'cycle', 'area', 'actor', 'search', 'action', 'from_date', 'to_date', 'sort', 'direction')}
            signature = hashlib.sha256(json.dumps(signature_params, sort_keys=True).encode()).hexdigest()
            raw_cursor = request.query_params.get('cursor')
            if raw_cursor:
                try:
                    state = signing.loads(raw_cursor, salt='audit-sort-cursor')
                except signing.BadSignature:
                    raise ValidationError({'cursor': 'Invalid audit cursor.'})
                if state.get('signature') != signature or not isinstance(state.get('offset'), int) or not isinstance(state.get('max_id'), int):
                    raise ValidationError({'cursor': 'Cursor does not match the selected audit filters and sort.'})
                offset, max_id = state['offset'], state['max_id']
                if offset < 0 or max_id < 0:
                    raise ValidationError({'cursor': 'Invalid audit cursor.'})
            else:
                offset, max_id = 0, qs.aggregate(last=Max('id'))['last'] or 0
            qs = qs.filter(pk__lte=max_id)
            if sort == 'actor':
                full_name = Trim(Concat(F('actor__first_name'), Value(' '), F('actor__last_name')))
                qs = qs.annotate(sort_value=Lower(Coalesce(NullIf(full_name, Value('')), F('actor__username'), Value('System'))))
            elif sort == 'scope':
                area_text = Coalesce(Cast(F('area_id'), CharField()),
                                     Cast(F('detail_area_id'), CharField()), output_field=CharField())
                qs = qs.annotate(sort_value=Lower(Case(
                    When(area__isnull=False, then=Concat(Value('Area #'), area_text)),
                    When(action__in=['area_created', 'area_updated', 'area_deleted'],
                         then=Concat(Value('Area #'), area_text)),
                    default=Value('Institution'), output_field=CharField())))
            elif sort in ('action', 'record'):
                qs = qs.annotate(sort_value=Lower(F(sort)))
            field = 'id' if sort == 'newest' else 'created_at' if sort == 'date' else 'sort_value'
            order = field if direction == 'asc' else '-' + field
            page = list(qs.order_by(order, '-id')[offset:offset + limit + 1])
            more = len(page) > limit
            page = page[:limit]
            next_cursor = signing.dumps({'signature': signature, 'offset': offset + len(page), 'max_id': max_id},
                                        salt='audit-sort-cursor') if more else None
            next_before = None
        return Response({'results': [{'id': e.id, 'actor': e.actor.get_full_name() or e.actor.username if e.actor else 'System',
            'actor_id': e.actor_id, 'action': e.action, 'record': e.record, 'detail': e.detail,
            'area_id': e.area_id if e.area_id is not None else
                (e.detail.get('area_id') if e.action in ['area_created', 'area_updated', 'area_deleted'] else None),
            'request_id': e.request_id, 'created_at': e.created_at} for e in page],
            'next_before': next_before, 'next_cursor': next_cursor})
