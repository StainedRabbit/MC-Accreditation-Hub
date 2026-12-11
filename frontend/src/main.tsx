import React, { useEffect, useId, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  LayoutDashboard,
  CircleDot,
  List,
  Folder,
  CircleCheck,
  ClipboardCheck,
  History,
  Search,
  Archive,
  RotateCcw,
  LogOut,
  Menu,
  X,
  Plus,
  ArrowRight,
  ArrowLeft,
  Download,
  Upload,
  ShieldCheck,
  Eye,
  EyeOff,
  FileText,
  Printer,
  KeyRound,
  LockKeyhole,
  Pencil,
  Trash2,
  Bell,
} from "lucide-react";
import { ApiError, api, apiHref, apiUrl, post } from "./api";
import mabiniLogoUrl from "./mabini-colleges-logo.png";
import "@fontsource-variable/inter";
import type {
  User,
  Cycle,
  Summary,
  Area,
  Requirement,
  Document,
  Version,
  Submission,
  Item,
  Audit,
  AuditPage,
  Certification,
  PackageAttempt,
  PackageChoice,
  AssignmentCandidate,
  SearchResults,
  ComplianceReport,
  ArchiveEntry,
} from "./types";
import "./styles.css";

const labels: Record<string, string> = {
  complete: "Complete",
  ready_for_completion_review: "Ready for Completion Review",
  reopened: "Reopened",
  approved: "Approved",
  for_verification: "For Verification",
  needs_revision: "Needs Revision",
  in_progress: "In Progress",
  missing: "Missing Evidence",
  revision_requested: "Revision Requested",
  revisions_requested: "Revisions Requested",
  submitted: "Submitted",
  withdrawn: "Withdrawn",
  rejected: "Rejected",
  expired: "Expired",
  outdated: "Outdated Criteria",
  excluded: "Not Applicable",
  draft: "Draft",
};
const date = (value: string | null) =>
  value
    ? new Date(
        value.length === 10 ? value + "T12:00:00+08:00" : value,
      ).toLocaleDateString("en-PH", {
        timeZone: "Asia/Manila",
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : "No deadline";
const reportDateTime = (value: string) =>
  new Date(value).toLocaleString("en-PH", { timeZone: "Asia/Manila", year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const dateTime = (value: string) => `${reportDateTime(value)} (Asia/Manila)`;
const auditDateTime = dateTime;
const percent = (value: number | null) =>
  value === null ? "N/A" : `${value}%`;
type SortState = { key: string; direction: "asc" | "desc" };
const newestSort: SortState = { key: "newest", direction: "desc" };
function nextSort(current: SortState, key: string): SortState {
  return { key, direction: current.key === key && current.direction === "asc" ? "desc" : "asc" };
}
function SortHeader({ label, sort, field, onSort }: { label: string; sort: SortState; field: string; onSort: (field: string) => void }) {
  const active = sort.key === field;
  return <th scope="col" aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}>
    <button type="button" className="sort-header" onClick={() => onSort(field)}>
      {label}<span aria-hidden="true" className="sort-indicator">{active ? (sort.direction === "asc" ? "▲" : "▼") : "↕"}</span>
    </button>
  </th>;
}
function sortRows<T>(rows: T[], sort: SortState, value: (row: T, key: string) => string | number | null, id: (row: T) => string | number): T[] {
  const collator = new Intl.Collator("en-PH", { sensitivity: "base", numeric: true });
  return [...rows].sort((a, b) => {
    const left = value(a, sort.key), right = value(b, sort.key);
    if (left === null && right !== null) return 1;
    if (right === null && left !== null) return -1;
    const difference = typeof left === "number" && typeof right === "number"
      ? left - right : collator.compare(String(left ?? ""), String(right ?? ""));
    return (difference * (sort.direction === "asc" ? 1 : -1)) || collator.compare(String(id(b)), String(id(a)));
  });
}
const timeValue = (value: string | null | undefined) => value ? new Date(value).getTime() : null;
function Badge({ status }: { status: string }) {
  return <span className={`badge ${status}`}>{labels[status] || status}</span>;
}
function Progress({ value, label }: { value: number | null; label: string }) {
  const percentage = Math.max(0, Math.min(100, Math.round(value ?? 0)));
  return (
    <div
      className="progress"
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percentage}
      aria-valuetext={`${percentage}%`}
    >
      <span style={{ width: `${percentage}%` }} />
    </div>
  );
}
function ErrorBox({ error }: { error: string }) {
  return error ? (
    <div className="error" role="alert">
      {error}
    </div>
  ) : null;
}

const canPreview = (version: Pick<Version, "content_type">) => ["application/pdf", "image/jpeg", "image/png"].includes(version.content_type);

function EvidencePreview({ version }: { version: Pick<Version, "id" | "original_name" | "content_type"> }) {
  const src = apiUrl(`document-versions/${version.id}/preview/`);
  return version.content_type === "application/pdf"
    ? <iframe className="evidence-preview-pdf" title={`Preview of ${version.original_name}`} src={src} />
    : <img className="evidence-preview-image" alt={`Preview of ${version.original_name}`} crossOrigin="use-credentials" src={src} />;
}

function Modal({
  title,
  children,
  close,
}: {
  title: string;
  children: React.ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const focusRestoreFrame = useRef<number | null>(null);
  useEffect(() => {
    if (focusRestoreFrame.current !== null) cancelAnimationFrame(focusRestoreFrame.current);
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    headingRef.current?.focus();
    return () => {
      if (dialog?.open) dialog.close();
      focusRestoreFrame.current = requestAnimationFrame(() => {
        if (opener?.isConnected) opener.focus();
        else document.querySelector<HTMLElement>("[data-page-heading]")?.focus();
        focusRestoreFrame.current = null;
      });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={headingId}
      onCancel={close}
      onKeyDown={(event) => {
        if (event.key !== "Tab" || !ref.current) return;
        const focusable = Array.from(ref.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        )).filter((element) => !element.hidden && getComputedStyle(element).visibility !== "hidden");
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if ((event.shiftKey && (document.activeElement === first || document.activeElement === headingRef.current)) ||
            (!event.shiftKey && document.activeElement === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }}
    >
      <div className="modal-heading">
        <h2 id={headingId} ref={headingRef} tabIndex={-1}>{title}</h2>
        <button
          className="icon-button"
          aria-label="Close dialog"
          onClick={close}
        >
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  );
}

function Login({
  onLogin,
  message,
}: {
  onLogin: (u: User) => void;
  message: string;
}) {
  const [error, setError] = useState(message),
    [busy, setBusy] = useState(false),
    [show, setShow] = useState(false),
    [recovery, setRecovery] = useState(false);
  const [resetLink, setResetLink] = useState(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    if (params.get("reset") !== "1") return null;
    const link = { uid: params.get("uid"), token: params.get("token") };
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    return link;
  });
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const f = new FormData(e.currentTarget);
    try {
      onLogin(
        await post<User>("auth/login/", {
          username: f.get("username"),
          password: f.get("password"),
          remember: f.get("remember") === "on",
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login-page">
      <section className="login-story">
        <div className="school-brand">
          <img className="logo mabini-logo" src={mabiniLogoUrl} alt="" aria-hidden="true" />
          <strong>Mabini Colleges, Inc.</strong>
        </div>
        <div className="story-content">
          <h1>
            Graduate School
            <br />
            Accreditation Hub
          </h1>
          <p>
            A centralized digital repository and compliance management platform
            supporting PACUCOA accreditation and quality assurance activities.
          </p>
          <div className="features">
            <div>
              🏛️ <span>Centralized Evidence Repository</span>
            </div>
            <div>
              ✅ <span>Compliance Monitoring</span>
            </div>
            <div>
              🔎 <span>Evidence Verification</span>
            </div>
            <div>
              📈 <span>Accreditation Readiness</span>
            </div>
          </div>
        </div>
        <footer>
          © {new Date().getFullYear()} Mabini Colleges, Inc. — Institution-Owned
          System
        </footer>
      </section>
      <section className="login-card">
        <img className="logo large mabini-logo" src={mabiniLogoUrl} alt="" aria-hidden="true" />
        <h2>MC Accreditation Hub</h2>
        <p>Graduate School Accreditation Management</p>
        <form onSubmit={submit}>
          <ErrorBox error={error} />
          <label>
            Email / Username
            <input name="username" autoComplete="username" required />
          </label>
          <label>
            Password
            <div className="password-field">
              <input
                name="password"
                type={show ? "text" : "password"}
                autoComplete="current-password"
                required
              />
              <button
                type="button"
                className="icon-button"
                aria-label={show ? "Hide password" : "Show password"}
                onClick={() => setShow(!show)}
              >
                {show ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </label>
          <label className="check">
            <input name="remember" type="checkbox" />
            Remember me for 8 hours
          </label>
          <button className="primary full" disabled={busy}>
            {busy ? "Signing in…" : "Sign In"}
          </button>
          <button type="button" className="link recovery-link" onClick={() => setRecovery(true)}>Forgot your password?</button>
        </form>
        <small>Institution-Owned System · Mabini Colleges, Inc.</small>
        {(recovery || resetLink) && <PasswordRecovery close={() => { setRecovery(false); setResetLink(null); }} uid={resetLink?.uid || null} token={resetLink?.token || null} />}
      </section>
    </main>
  );
}

const nav = [
  ["dashboard", "Dashboard", LayoutDashboard],
  ["areas", "Accreditation Areas", CircleDot],
  ["requirements", "Requirements", List],
  ["documents", "Evidence Repository", Folder],
  ["reviews", "Evidence Verification", ClipboardCheck],
  ["compliance", "Compliance Monitoring", CircleCheck],
  ["archive", "Archive", Archive],
  ["search", "Search", Search],
  ["reports", "Reports", FileText],
  ["audit", "Audit Trail", History],
] as const;
const subtitles: Record<string, string> = {
  dashboard: "Graduate School Accreditation Dashboard",
  areas: "Manage and monitor accreditation area categories",
  requirements: "All requirements and evidence status",
  documents: "Digital repository of accreditation documents",
  reviews: "Review submitted evidence and record decisions",
  compliance: "Track compliance across all accreditation areas",
  archive: "Browse and restore archived cycles, areas, and requirements",
  search: "Find requirements and evidence you are authorized to access",
  reports: "Printable compliance summaries and CSV export",
  audit: "System activity and change log",
};

function ArchivePage({ refreshKey, onRestore }: {
  refreshKey: number;
  onRestore: (target: { kind: "cycle" | "area" | "requirement"; id: number; title: string }) => void;
}) {
  const [entries, setEntries] = useState<ArchiveEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retryKey, setRetryKey] = useState(0);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [cycle, setCycle] = useState("");
  const [area, setArea] = useState("");
  const generation = useRef(0);
  useEffect(() => {
    const current = ++generation.current;
    setLoading(true);
    setError("");
    api<ArchiveEntry[]>("archive/").then((rows) => {
      if (current === generation.current) setEntries(rows);
    }).catch((e) => {
      if (current === generation.current) setError((e as Error).message);
    }).finally(() => {
      if (current === generation.current) setLoading(false);
    });
    return () => { generation.current += 1; };
  }, [refreshKey, retryKey]);

  useEffect(() => {
    const cycleIds = new Set(entries.map((entry) => String(entry.cycle.id)));
    const areaIds = new Set(entries.flatMap((entry) => entry.area ? [String(entry.area.id)] : []));
    if (cycle && !cycleIds.has(cycle)) setCycle("");
    if (area && !areaIds.has(area)) setArea("");
  }, [entries]);

  const cycles = [...new Map(entries.map((entry) => [entry.cycle.id, entry.cycle] as const)).values()]
    .sort((a, b) => a.title.localeCompare(b.title));
  const areas = [...new Map(entries.filter((entry) => entry.area)
    .map((entry) => [entry.area!.id, { ...entry.area!, cycleTitle: entry.cycle.title }] as const)).values()]
    .sort((a, b) => `${a.cycleTitle} ${a.title}`.localeCompare(`${b.cycleTitle} ${b.title}`));
  const archivedCyclesByArea = new Map<number, Set<number>>();
  entries.forEach((entry) => {
    if (entry.area) {
      const cycleIds = archivedCyclesByArea.get(entry.area.id) || new Set<number>();
      cycleIds.add(entry.cycle.id);
      archivedCyclesByArea.set(entry.area.id, cycleIds);
    }
  });
  const filtered = entries.filter((entry) => {
    const matchesKind = !kind || entry.type === kind;
    const matchesCycle = !cycle || String(entry.cycle.id) === cycle;
    const selectedArea = Number(area);
    const matchesArea = !area || entry.area?.id === selectedArea ||
      (entry.type === "cycle" && Boolean(archivedCyclesByArea.get(selectedArea)?.has(entry.cycle.id)));
    const searchText = [entry.title, entry.code, entry.responsible, entry.cycle.title,
      entry.area?.title, entry.area?.code, entry.archive_source.title, entry.archive_reason,
      entry.direct_archive_reason].filter(Boolean).join(" ").toLowerCase();
    return matchesKind && matchesCycle && matchesArea && searchText.includes(search.trim().toLowerCase());
  });
  const typeLabel = (value: ArchiveEntry["type"]) => value === "area" ? "Accreditation area" : value === "cycle" ? "Cycle" : "Requirement";

  return <section className="archive-page">
    <div className="page-heading">
      <div>
        <h1>Archived records</h1>
        <p>{loading ? "Loading archived records…" : `${filtered.length} archived ${filtered.length === 1 ? "record" : "records"}`}</p>
      </div>
    </div>
    <div className="archive-filters panel">
      <label>Search<input aria-label="Search archived records" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, code, cycle, area, or reason" /></label>
      <label>Record type<select aria-label="Filter archived records by type" value={kind} onChange={(event) => setKind(event.target.value)}>
        <option value="">All types</option><option value="cycle">Cycles</option><option value="area">Areas</option><option value="requirement">Requirements</option>
      </select></label>
      <label>Cycle<select aria-label="Filter archived records by cycle" value={cycle} onChange={(event) => setCycle(event.target.value)}>
        <option value="">All cycles</option>{cycles.map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
      </select></label>
      <label>Area<select aria-label="Filter archived records by area" value={area} onChange={(event) => setArea(event.target.value)}>
        <option value="">All areas</option>{areas.map((entry) => <option key={entry.id} value={entry.id}>{entry.title} · {entry.cycleTitle}</option>)}
      </select></label>
    </div>
    {error && <><ErrorBox error={error} /><button className="link" onClick={() => setRetryKey((key) => key + 1)}>Retry loading archived records</button></>}
    {loading && <div className="loading-line" role="status">Loading archived records…</div>}
    {!loading && !error && !filtered.length && <div className="panel empty archive-empty">
      <Archive size={24} aria-hidden="true" />
      <h2>{entries.length ? "No archived records match these filters" : "Nothing has been archived yet"}</h2>
      <p>{entries.length ? "Try changing or clearing a filter." : "Archived cycles, accreditation areas, and requirements will appear here."}</p>
    </div>}
    {!loading && !error && !!filtered.length && <div className="panel table-wrap archive-table">
      <table>
        <thead><tr><th scope="col">Record</th><th scope="col">Location</th><th scope="col">Archive details</th><th scope="col">Restore</th></tr></thead>
        <tbody>{filtered.map((entry) => {
          const inherited = entry.archive_source.type !== entry.type;
          return <tr key={`${entry.type}:${entry.id}`}>
            <td><strong>{entry.title}</strong><small>{typeLabel(entry.type)}{entry.code ? ` · ${entry.code}` : ""}</small>
              {entry.archived_directly && inherited && <span className="badge archive-direct-badge">Also archived directly</span>}
            </td>
            <td><strong>{entry.cycle.title}</strong><small>{entry.area ? `${entry.area.title}${entry.area.code ? ` · ${entry.area.code}` : ""}` : "Cycle record"}</small></td>
            <td><span className="archive-source">{inherited ? `Inherited from ${typeLabel(entry.archive_source.type)}` : "Archived directly"}: {entry.archive_source.title}</span>
              <small>{dateTime(entry.archived_at)}</small>
              {entry.archived_by && <small>Archived by {entry.archived_by}</small>}
              {entry.archive_reason && <small className="archive-reason">Reason: {entry.archive_reason}</small>}
              {entry.archived_directly && inherited && entry.direct_archived_at && <small>Direct archive date: {dateTime(entry.direct_archived_at)}</small>}
              {entry.archived_directly && inherited && entry.direct_archived_by && <small>Directly archived by {entry.direct_archived_by}</small>}
              {entry.archived_directly && inherited && entry.direct_archive_reason && <small className="archive-reason">Direct archive reason: {entry.direct_archive_reason}</small>}
            </td>
            <td>{entry.restore_blocked_by ? <span className="restore-blocked">Restore {entry.restore_blocked_by.type} “{entry.restore_blocked_by.title}” first.</span>
              : entry.can_restore ? <button className="secondary archive-restore" onClick={() => onRestore({ kind: entry.type, id: entry.id, title: entry.title })}><RotateCcw size={15} /> Restore</button>
              : <span className="archive-readonly">{entry.restore_unavailable_reason || "Read only"}</span>}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
  </section>;
}

function AuditTrail({ cycle, security }: { cycle: string; security: boolean }) {
  const [kind, setKind] = useState<"academic" | "security">(security ? "security" : "academic");
  const [sort, setSort] = useState<SortState>(newestSort);
  const [search, setSearch] = useState("");
  const [action, setAction] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [events, setEvents] = useState<Audit[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [filtersDirty, setFiltersDirty] = useState(false);
  const [expanded, setExpanded] = useState<number | null>(null);
  const generation = useRef(0);
  function invalidateAuditSearch() {
    generation.current += 1;
    setEvents([]);
    setNext(null);
    setError("");
    setLoading(false);
    setFiltersDirty(true);
    setExpanded(null);
  }
  async function load(cursor?: string) {
    if (cursor && filtersDirty) return;
    const current = ++generation.current;
    setLoading(true);
    setError("");
    setFiltersDirty(false);
    const params = new URLSearchParams({ kind, limit: "50" });
    if (kind === "academic" && cycle) params.set("cycle", cycle);
    if (search.trim()) params.set("search", search.trim());
    if (action.trim()) params.set("action", action.trim());
    if (fromDate) params.set("from_date", fromDate);
    if (toDate) params.set("to_date", toDate);
    params.set("sort", sort.key);
    params.set("direction", sort.direction);
    if (cursor) params.set("cursor", cursor);
    try {
      const page = await api<AuditPage>(`audit/?${params}`);
      if (current !== generation.current) return;
      setEvents((old) => cursor ? [...old, ...page.results] : page.results);
      setNext(page.next_cursor || null);
    } catch (e) {
      if (current === generation.current) setError((e as Error).message);
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }
  useEffect(() => {
    invalidateAuditSearch();
    void load();
    return () => { generation.current += 1; };
  }, [kind, cycle, sort, search, action, fromDate, toDate]);
  return <>
    <div className="page-heading"><div><h1>Audit Trail</h1><p>Authorized history with older events available</p></div></div>
    <div className="panel audit-filters">
      <div className="audit-filter-fields">
      {security && <label>History type <select value={kind} onChange={(e) => { invalidateAuditSearch(); setKind(e.target.value as "academic" | "security"); }}>
        <option value="security">Security and account</option><option value="academic">Scoped academic</option>
      </select></label>}
      <label>Search <input value={search} onChange={(e) => setSearch(e.target.value)} maxLength={120} /></label>
      <label>Action <input value={action} onChange={(e) => setAction(e.target.value)} maxLength={80} /></label>
      <label>From date <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} /></label>
      <label>To date <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} /></label>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
    <div className="panel table-wrap audit-table">
      <div className="audit-mobile-sort"><label>Sort by <select value={sort.key} onChange={(event) => setSort({ key: event.target.value, direction: "asc" })}>
        <option value="newest">Newest</option><option value="actor">User</option><option value="action">Action</option>
        <option value="record">Record</option><option value="scope">Scope</option><option value="date">Date &amp; Time</option>
      </select></label><button type="button" className="secondary" onClick={() => setSort((old) => ({ ...old, direction: old.direction === "asc" ? "desc" : "asc" }))}>
        {sort.direction === "asc" ? "Ascending" : "Descending"}</button></div>
      <table><thead><tr>
        {([ ["User", "actor"], ["Action", "action"], ["Record", "record"], ["Scope", "scope"], ["Date & Time", "date"] ] as const).map(([label, field]) =>
          <SortHeader key={field} label={label} field={field} sort={sort} onSort={(key) => setSort((old) => nextSort(old, key))} />)}<th>Details</th></tr></thead>
      <tbody>{events.map((e) => <React.Fragment key={e.id}>
        <tr><td data-label="User"><strong>{e.actor}</strong></td><td data-label="Action"><span className="audit-action">{e.action.replaceAll("_", " ")}</span></td>
        <td data-label="Record">{e.record}</td><td data-label="Scope">{e.area_id === null ? "Institution" : `Area #${e.area_id}`}</td>
        <td data-label="Date & Time"><time dateTime={e.created_at}>{auditDateTime(e.created_at)}</time></td>
        <td data-label="Details"><button type="button" className="link audit-detail-toggle" aria-expanded={expanded === e.id}
          aria-controls={expanded === e.id ? `audit-detail-${e.id}` : undefined} onClick={() => setExpanded(expanded === e.id ? null : e.id)}>
          {expanded === e.id ? "Hide details" : "View details"}</button></td></tr>
        {expanded === e.id && <tr className="audit-expanded"><td colSpan={6}><div id={`audit-detail-${e.id}`}>
          <h3>Event details</h3>
          <dl><dt>Request correlation</dt><dd>{e.request_id || "Not available"}</dd>
            {Object.entries(e.detail || {}).map(([key, value]) => <React.Fragment key={key}>
              <dt>{key.replaceAll("_", " ")}</dt>
              <dd>{value !== null && typeof value === "object" ? <pre>{JSON.stringify(value, null, 2)}</pre> : String(value ?? "—")}</dd>
            </React.Fragment>)}</dl>
        </div></td></tr>}
      </React.Fragment>)}</tbody></table>
      {!events.length && !loading && <div className="empty">{filtersDirty ? "Apply filters to view audit events." : "No audit events in this authorized scope."}</div>}
      {next && !filtersDirty && <button className="secondary audit-more" type="button" onClick={() => void load(next)} disabled={loading}>Load older events</button>}
    </div>
  </>;
}

type WorkNotification = { id: number; kind: string; message: string; requirement_id: number; requirement_title: string; cycle_id: number; area_title: string; created_at: string; read_at: string | null };
type NotificationInbox = { unread_count: number; results: WorkNotification[] };

function Notifications({ onOpen }: { onOpen: (item: WorkNotification) => void }) {
  const [data, setData] = useState<NotificationInbox | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    async function load() {
      try { const result = await api<NotificationInbox>("notifications/"); if (active) { setData(result); setError(""); } }
      catch { if (active) setError("Unable to load notifications. Please try again."); }
    }
    void load();
    const timer = window.setInterval(load, 60000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  async function mark(path: string) {
    setBusy(true);
    try { await post(path, {}); setData(await api<NotificationInbox>("notifications/")); setError(""); return true; }
    catch { setError("Unable to update notifications. Please try again."); return false; }
    finally { setBusy(false); }
  }
  return <div className="notifications">
    <button className="notification-bell" type="button" aria-label={`Notifications${data?.unread_count ? `, ${data.unread_count} unread` : ""}`} aria-expanded={open} aria-controls="notification-inbox" onClick={() => setOpen(!open)}><Bell size={20}/>{!!data?.unread_count && <span className="notification-count">{data.unread_count > 99 ? "99+" : data.unread_count}</span>}</button>
    {open && <section className="notification-panel" id="notification-inbox" aria-label="Notifications" onKeyDown={(event) => { if (event.key === "Escape") setOpen(false); }}>
      <div className="notification-heading"><strong>Notifications</strong><button type="button" className="link" disabled={busy || !data?.unread_count} onClick={() => void mark("notifications/read-all/")}>Mark all read</button></div>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Loading notifications…</p>}
      {data && !data.results.length && <p>No notifications yet.</p>}
      <ul>{data?.results.map(item => <li key={item.id} className={item.read_at ? "" : "unread"}><button type="button" disabled={busy} onClick={async () => { if (item.read_at || await mark(`notifications/${item.id}/read/`)) { setOpen(false); onOpen(item); } }}><strong>{item.message}</strong><span>{item.requirement_title} · {item.area_title}</span><time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString()}</time></button></li>)}</ul>
    </section>}
  </div>;
}

function App() {
  const [user, setUser] = useState<User | null>(null),
    [initializing, setInitializing] = useState(true),
    [sessionMessage, setSessionMessage] = useState("");
  const [page, setPage] = useState("dashboard"),
    [mobile, setMobile] = useState(false);
  const [notificationTarget, setNotificationTarget] = useState<{ requirement: number; cycle: string } | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuCloseButtonRef = useRef<HTMLButtonElement>(null);
  const pageHeadingRef = useRef<HTMLHeadingElement>(null);
  const [requirementSort, setRequirementSort] = useState<SortState>(newestSort);
  const [documentSort, setDocumentSort] = useState<SortState>(newestSort);
  const [packageSort, setPackageSort] = useState<SortState>(newestSort);
  const [submissionSort, setSubmissionSort] = useState<SortState>(newestSort);
  const [reportSort, setReportSort] = useState<SortState>(newestSort);
  const [showArchivedCycles, setShowArchivedCycles] = useState(false),
    [showArchivedAreas, setShowArchivedAreas] = useState(false),
    [showArchivedRequirements, setShowArchivedRequirements] = useState(false);
  const [cycles, setCycles] = useState<Cycle[]>([]),
    [cycle, setCycle] = useState(""),
    [areas, setAreas] = useState<Area[]>([]);
  const [requirements, setRequirements] = useState<Requirement[]>([]),
    [documents, setDocuments] = useState<Document[]>([]),
    [submissions, setSubmissions] = useState<Submission[]>([]),
    [packages, setPackages] = useState<PackageAttempt[]>([]),
    [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState(""),
    [loading, setLoading] = useState(false),
    [notice, setNotice] = useState(""),
    [search, setSearch] = useState(""),
    [areaFilter, setAreaFilter] = useState(""),
    [statusFilter, setStatusFilter] = useState(""),
    [overdueOnly, setOverdueOnly] = useState(false);
  const [searchTerm, setSearchTerm] = useState(""),
    [searchResults, setSearchResults] = useState<SearchResults | null>(null),
    [searchLoading, setSearchLoading] = useState(false),
    [searchError, setSearchError] = useState("");
  const [reportArea, setReportArea] = useState(""),
    [reportStatus, setReportStatus] = useState(""),
    [reportOverdue, setReportOverdue] = useState(false),
    [reportArchived, setReportArchived] = useState(false),
    [report, setReport] = useState<ComplianceReport | null>(null),
    [reportKey, setReportKey] = useState(""),
    [reportLoading, setReportLoading] = useState(false),
    [reportError, setReportError] = useState("");
  const [detail, setDetail] = useState<Requirement | null>(null),
    [docDetail, setDocDetail] = useState<Document | null>(null);
  const [detailOrigin, setDetailOrigin] = useState<{ requirement: number } | { document: string } | null>(null);
  const [previewVersion, setPreviewVersion] = useState<Version | null>(null);
  useEffect(() => { setPreviewVersion(null); }, [detail?.id]);
  const [requirementForm, setRequirementForm] = useState(false),
    [editing, setEditing] = useState<Requirement | null>(null);
  const [security, setSecurity] = useState(false),
    [cycleTransition, setCycleTransition] = useState<"close" | "reopen" | null>(null),
    [archiveTransition, setArchiveTransition] = useState<{ kind: "cycle" | "area" | "requirement"; action: "archive" | "restore"; id: number; title: string } | null>(null);
  const [archiveRevision, setArchiveRevision] = useState(0);
  const [areaForm, setAreaForm] = useState<Area | "new" | null>(null);
  const [areaAccess, setAreaAccess] = useState<Area | null>(null);
  const [areaComments, setAreaComments] = useState<Area | null>(null);
  const [upload, setUpload] = useState<{
      doc?: Document;
      item?: Item;
      requirement?: number;
      area?: number;
    } | null>(null),
    [assignmentRequirement, setAssignmentRequirement] = useState<Requirement | null>(null),
    [stewardshipDocument, setStewardshipDocument] = useState<Document | null>(null),
    [mappingItem, setMappingItem] = useState<Item | null>(null),
    [review, setReview] = useState<Submission | null>(null),
    [packageEditor, setPackageEditor] = useState<{ requirement: Requirement; draft?: PackageAttempt } | null>(null),
    [packageReview, setPackageReview] = useState<PackageAttempt | null>(null),
    [certification, setCertification] = useState<{
      requirement: Requirement;
      outcome: "complete" | "reopened";
    } | null>(null);
  const requestGeneration = useRef(0);
  const searchGeneration = useRef(0);
  const reportGeneration = useRef(0);
  const detailGeneration = useRef(0);
  const contextRef = useRef({ cycle, userId: user?.id ?? null });
  contextRef.current = { cycle, userId: user?.id ?? null };
  const selectedReportKey = JSON.stringify([user?.id ?? null, cycle, reportArea, reportStatus, reportOverdue, reportArchived, reportSort]);
  const reportReady = Boolean(report && !reportLoading && !reportError && reportKey === selectedReportKey &&
    report.selected_filters.cycle_id === Number(cycle) &&
    report.selected_filters.area_id === (reportArea ? Number(reportArea) : null) &&
    report.selected_filters.status === (reportStatus || null) &&
    report.selected_filters.overdue === reportOverdue &&
    report.selected_filters.archived === reportArchived);
  function invalidateSearch() {
    searchGeneration.current += 1;
    setSearchResults(null);
    setSearchError("");
    setSearchLoading(false);
  }
  function invalidateReport() {
    reportGeneration.current += 1;
    setReport(null);
    setReportKey("");
    setReportError("");
    setReportLoading(false);
  }
  function invalidateDetails() {
    detailGeneration.current += 1;
    setDetail(null);
    setDocDetail(null);
    setDetailOrigin(null);
  }
  function clearWorkspace() {
    requestGeneration.current += 1;
    contextRef.current = { cycle: "", userId: null };
    invalidateSearch();
    invalidateReport();
    invalidateDetails();
    setCycle("");
    setArchiveTransition(null);
    setCycles([]);
    setAreas([]);
    setRequirements([]);
    setDocuments([]);
    setSubmissions([]);
    setPackages([]);
    setSummary(null);
    setRequirementSort(newestSort);
    setDocumentSort(newestSort);
    setPackageSort(newestSort);
    setSubmissionSort(newestSort);
    setReportSort(newestSort);
    setOverdueOnly(false);
    setReportOverdue(false);
    setReportArchived(false);
    setShowArchivedCycles(false);
    setShowArchivedAreas(false);
    setShowArchivedRequirements(false);
    setUpload(null);
    setReview(null);
    setPackageEditor(null);
    setPackageReview(null);
    setCertification(null);
    setAreaForm(null);
    setAreaAccess(null);
    setAreaComments(null);
    setMappingItem(null);
    setAssignmentRequirement(null);
    setStewardshipDocument(null);
    setRequirementForm(false);
    setSecurity(false);
    setCycleTransition(null);
    setLoading(false);
    setError("");
    setNotice("");
    setNotificationTarget(null);
  }
  useEffect(() => {
    api<User>("auth/me/")
      .then(setUser)
      .catch(() => {})
      .finally(() => setInitializing(false));
    const expired = () => {
      clearWorkspace();
      setUser(null);
      setSessionMessage("Your session expired. Please sign in again.");
    };
    window.addEventListener("session-expired", expired);
    return () => window.removeEventListener("session-expired", expired);
  }, []);
  useEffect(() => {
    let active = true;
    if (user) {
      api<Cycle[]>("cycles/?archived=1")
        .then((c) => {
          if (!active) return;
          setCycles(c);
          setCycle(c.find((entry) => !entry.archived_at) ? String(c.find((entry) => !entry.archived_at)!.id) : c[0] ? String(c[0].id) : "");
          if (c.length && c.every((entry) => entry.archived_at)) setShowArchivedCycles(true);
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    }
    return () => {
      active = false;
    };
  }, [user]);
  async function refresh(includeDetails = true) {
    if (!cycle) return;
    const generation = ++requestGeneration.current;
    setLoading(true);
    setError("");
    try {
      const suffix = `?cycle=${cycle}`;
      const [a, r, d, s, p, c] = await Promise.all([
        api<Area[]>("areas/" + suffix + (showArchivedAreas ? "&archived=1" : "")),
        api<Requirement[]>("requirements/" + suffix + (showArchivedRequirements || selectedCycle?.archived_at ? "&archived=1" : "")),
        api<Document[]>("documents/" + suffix),
        api<Submission[]>("submissions/" + suffix),
        api<PackageAttempt[]>("packages/" + suffix),
        api<Summary>("compliance/" + suffix),
      ]);
      if (generation !== requestGeneration.current) return;
      setAreas(a);
      setRequirements(r);
      setDocuments(d);
      setSubmissions(s);
      setPackages(p);
      setSummary(c);
      if (includeDetails && detail) {
        const updated = await api<Requirement>(`requirements/${detail.id}/`);
        if (generation === requestGeneration.current)
          setDetail((current) =>
            current?.id === detail.id ? updated : current,
          );
      }
      if (includeDetails && docDetail) {
        const updated = await api<Document>(`documents/${docDetail.id}/`);
        if (generation === requestGeneration.current)
          setDocDetail((current) =>
            current?.id === docDetail.id ? updated : current,
          );
      }
    } catch (e) {
      if (generation === requestGeneration.current)
        setError((e as Error).message);
    } finally {
      if (generation === requestGeneration.current) setLoading(false);
    }
  }
  const selectedCycle = cycles.find((c) => String(c.id) === cycle);
  useEffect(() => {
    if (user && cycle) {
      setDetail(null);
      setDocDetail(null);
      setDetailOrigin(null);
      void refresh(false);
    }
    return () => {
      requestGeneration.current += 1;
    };
  }, [cycle, user, showArchivedAreas, showArchivedRequirements, selectedCycle?.archived_at]);
  const visibleCycles = cycles.filter((entry) => showArchivedCycles || !entry.archived_at);
  useEffect(() => {
    if (mobile) {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (mobile) menuCloseButtonRef.current?.focus();
      }));
    }
  }, [mobile]);
  function navigate(next: string) {
    if (next !== page) {
      invalidateSearch();
      invalidateReport();
    }
    invalidateDetails();
    setPage(next);
    setMobile(false);
    setCertification(null);
    setSearch("");
    setAreaFilter("");
    setStatusFilter("");
    setOverdueOnly(false);
    setNotice("");
    requestAnimationFrame(() => pageHeadingRef.current?.focus());
  }
  function closeMobileNavigation() {
    setMobile(false);
    requestAnimationFrame(() => menuButtonRef.current?.focus());
  }
  async function runSearch(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!cycle || !user) return;
    const generation = ++searchGeneration.current;
    const key = { cycle, userId: user.id };
    setSearchLoading(true);
    setSearchError("");
    setSearchResults(null);
    try {
      const result = await api<SearchResults>(`search/?cycle=${cycle}&q=${encodeURIComponent(searchTerm)}`);
      if (generation === searchGeneration.current && contextRef.current.cycle === key.cycle && contextRef.current.userId === key.userId)
        setSearchResults(result);
    } catch (e) {
      if (generation === searchGeneration.current) setSearchError((e as Error).message);
    } finally {
      if (generation === searchGeneration.current) setSearchLoading(false);
    }
  }
  async function loadMoreSearch(kind: "requirements" | "documents") {
    if (!cycle || !user || !searchResults || searchLoading) return;
    const cursor = kind === "requirements" ? searchResults.next_requirements : searchResults.next_documents;
    if (!cursor) return;
    const generation = ++searchGeneration.current;
    const key = { cycle, userId: user.id };
    setSearchLoading(true);
    setSearchError("");
    try {
      const params = new URLSearchParams({ cycle, q: searchTerm, kind,
        [kind === "requirements" ? "requirements_after" : "documents_after"]: String(cursor) });
      const result = await api<SearchResults>(`search/?${params}`);
      if (generation === searchGeneration.current && contextRef.current.cycle === key.cycle && contextRef.current.userId === key.userId) {
        setSearchResults((previous) => previous ? ({
          ...previous,
          requirements: kind === "requirements" ? [...previous.requirements, ...result.requirements] : previous.requirements,
          documents: kind === "documents" ? [...previous.documents, ...result.documents] : previous.documents,
          next_requirements: kind === "requirements" ? result.next_requirements : previous.next_requirements,
          next_documents: kind === "documents" ? result.next_documents : previous.next_documents,
        }) : null);
      }
    } catch (error) {
      if (generation === searchGeneration.current) setSearchError((error as Error).message);
    } finally {
      if (generation === searchGeneration.current) setSearchLoading(false);
    }
  }
  async function loadReport() {
    if (!cycle || !user) return;
    const generation = ++reportGeneration.current;
    const key = JSON.stringify([user.id, cycle, reportArea, reportStatus, reportOverdue, reportArchived, reportSort]);
    setReportLoading(true);
    setReportError("");
    setReport(null);
    setReportKey("");
    try {
      const params = new URLSearchParams({ cycle });
      if (reportArea) params.set("area", reportArea);
      if (reportStatus) params.set("status", reportStatus);
      if (reportOverdue) params.set("overdue", "1");
      if (reportArchived) params.set("archived", "1");
      params.set("sort", reportSort.key);
      params.set("direction", reportSort.direction);
      const result = await api<ComplianceReport>(`reports/compliance/?${params}`);
      if (generation === reportGeneration.current &&
          contextRef.current.cycle === cycle && contextRef.current.userId === user.id) {
        setReport(result);
        setReportKey(key);
      }
    } catch (e) {
      if (generation === reportGeneration.current) {
        setReportError((e as Error).message);
        setReport(null);
      }
    } finally {
      if (generation === reportGeneration.current) setReportLoading(false);
    }
  }
  useEffect(() => {
    if (page === "reports" && cycle) void loadReport();
  }, [page, cycle, reportArea, reportStatus, reportOverdue, reportArchived, reportSort, user?.id]);
  useEffect(() => {
    if (reportArea && !areas.some((area) => String(area.id) === reportArea)) {
      invalidateReport();
      setReportArea("");
    }
  }, [areas, reportArea]);
  async function openRequirement(id: number, fromDocument?: string) {
    const generation = ++detailGeneration.current;
    const key = { cycle, userId: user?.id ?? null };
    setError("");
    try {
      const fresh = await api<Requirement>(`requirements/${id}/`);
      if (generation !== detailGeneration.current || contextRef.current.cycle !== key.cycle || contextRef.current.userId !== key.userId) return;
      setDetail(fresh);
      setPage("requirements");
      setDocDetail(null);
      setCertification(null);
      setDetailOrigin(fromDocument ? { document: fromDocument } : null);
      requestAnimationFrame(() => pageHeadingRef.current?.focus());
    } catch (e) {
      if (generation === detailGeneration.current) setError((e as Error).message);
    }
  }
  useEffect(() => {
    if (notificationTarget && cycle === notificationTarget.cycle) {
      const id = notificationTarget.requirement;
      setNotificationTarget(null);
      void openRequirement(id);
    }
  }, [notificationTarget, cycle]);
  async function openDocument(id: string, fromRequirement?: number) {
    const generation = ++detailGeneration.current;
    const key = { cycle, userId: user?.id ?? null };
    setError("");
    try {
      const fresh = await api<Document>(`documents/${id}/`);
      if (generation !== detailGeneration.current || contextRef.current.cycle !== key.cycle || contextRef.current.userId !== key.userId) return;
      setDocDetail(fresh);
      setPage("documents");
      setDetail(null);
      setDetailOrigin(fromRequirement ? { requirement: fromRequirement } : null);
      requestAnimationFrame(() => pageHeadingRef.current?.focus());
    } catch (e) {
      if (generation === detailGeneration.current) setError((e as Error).message);
    }
  }
  function browseRelated(destination: "requirements" | "documents", area: number, origin: { requirement: number } | { document: string }) {
    navigate(destination);
    if (areas.some((entry) => entry.id === area)) setAreaFilter(String(area));
    setDetailOrigin(origin);
  }
  async function changed(message: string) {
    setNotice(message);
    setPackageSort(newestSort);
    setSubmissionSort(newestSort);
    await refresh();
  }
  async function openPackageEditor(requirement: Requirement, draft?: PackageAttempt) {
    try {
      const fresh = await api<Requirement>(`requirements/${requirement.id}/`);
      setPackageEditor({ requirement: fresh, draft: draft && fresh.packages?.find((attempt) => attempt.id === draft.id) });
    } catch (failure) { setError((failure as Error).message); }
  }
  async function submitEvidence(mapping: number, version: number) {
    try {
      await post("submissions/", { mapping, version });
      await changed("Evidence submitted for review.");
    } catch (failure) { setError((failure as Error).message); }
  }
  async function packageAction(packageId: number, action: "submit" | "withdraw" | "resubmit", requiresOverride = false) {
    if (action === "withdraw" && !window.confirm("Withdraw this submitted package attempt? Its history will remain available.")) return;
    const overrideReason = requiresOverride && action !== "withdraw" ? window.prompt("Coordinator override reason for this package action") : null;
    if (requiresOverride && action !== "withdraw" && !overrideReason?.trim()) return;
    try {
      await post(`packages/${packageId}/${action}/`, action === "withdraw" ? { confirm: true } : overrideReason ? { override_reason: overrideReason } : {});
      await changed(action === "submit" ? "Package submitted for review." : action === "withdraw" ? "Package withdrawn; its history is preserved." : "New draft attempt created.");
    } catch (error) {
      if (action === "submit") {
        try {
          const current = await api<PackageAttempt>(`packages/${packageId}/`);
          if (current.owner_id === user?.id && current.submitted_at && current.status !== "draft") {
            await changed(current.status === "submitted"
              ? "Package submitted for review. Its saved status was recovered."
              : `Package attempt is now ${labels[current.status] || current.status}.`);
            return;
          }
        } catch {
          // Keep the original submit error if the status lookup is unavailable.
        }
      }
      const uncertain = !(error instanceof ApiError) || error.status >= 500;
      setError(action === "submit" && uncertain
        ? "We couldn't confirm the package submission. Refresh to check its status before retrying."
        : (error as Error).message);
    }
  }
  async function transitionCycle(action: "close" | "reopen", rationale: string) {
    if (!selectedCycle) return;
    const result = await post<{ detail: string }>(`cycles/${selectedCycle.id}/${action}/`, { rationale });
    setCycles(await api<Cycle[]>("cycles/?archived=1"));
    setCycleTransition(null);
    await changed(result.detail);
  }
  async function transitionArchive(action: "archive" | "restore", rationale: string) {
    if (!archiveTransition) return;
    const target = archiveTransition;
    const endpoint = target.kind === "cycle" ? `cycles/${target.id}/${action}/` : target.kind === "area" ? `areas/${target.id}/${action}/` : `requirements/${target.id}/${action}/`;
    const result = await post<{ detail: string }>(endpoint, { rationale });
    if (target.kind === "cycle") {
      setCycles(await api<Cycle[]>("cycles/?archived=1"));
      if (action === "archive") setShowArchivedCycles(true);
      setReportArchived(action === "archive");
      setShowArchivedRequirements(action === "archive");
      invalidateReport();
    } else if (target.kind === "area") {
      if (action === "archive") {
        setShowArchivedAreas(true);
        setShowArchivedRequirements(true);
      }
    } else {
      setShowArchivedRequirements(action === "archive");
    }
    setArchiveTransition(null);
    setArchiveRevision((revision) => revision + 1);
    await changed(result.detail);
  }
  if (initializing)
    return <div className="loading-page">Loading MC Accreditation Hub…</div>;
  if (!user)
    return (
      <Login
        message={sessionMessage}
        onLogin={(u) => {
          clearWorkspace();
          setUser(u);
          navigate("dashboard");
        }}
      />
    );
  const title = nav.find((n) => n[0] === page)?.[1] || "Dashboard";
  const currentSubmissions = submissions.filter((s) => s.current);
  const sortedPackages = sortRows(packages, packageSort, (item, key) => ({
    newest: item.id, requirement: item.requirement_title, attempt: item.number,
    owner: item.owner, status: labels[item.status] || item.status,
  } as Record<string, string | number>)[key] ?? null, (item) => item.id);
  const sortedSubmissions = sortRows(currentSubmissions, submissionSort, (item, key) => ({
    newest: item.id, evidence: item.document_title, requirement: item.requirement_title,
    submitter: item.submitted_by, status: labels[item.status] || item.status,
  } as Record<string, string | number>)[key] ?? null, (item) => item.id);
  const canManage = areas.some((a) => a.can_manage);
  const canAddArea = Boolean(selectedCycle?.status === "active" && user.assignments.some(
    (a) => a.role === "coordinator" && a.cycle_id === selectedCycle.id && a.area_id === null,
  ));
  async function deleteArea(area: Area) {
    if (!window.confirm(`Delete the empty area “${area.title}”?`)) return;
    try {
      await api(`areas/${area.id}/`, { method: "DELETE" });
      await changed("Accreditation area deleted.");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const filteredRequirements = requirements.filter(
    (r) =>
      (!areaFilter || String(r.area) === areaFilter) &&
      (!statusFilter || r.status === statusFilter) &&
      (!overdueOnly || r.overdue) &&
      `${r.title} ${r.code} ${r.description} ${r.responsible}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  const sortedRequirements = sortRows(filteredRequirements, requirementSort, (item, key) => ({
    newest: item.id, requirement: item.title, area: item.area_title,
    evidence: item.required_items ? item.approved_items / item.required_items : 0,
    responsible: item.responsible, status: labels[item.status] || item.status,
    deadline: timeValue(item.deadline),
  } as Record<string, string | number | null>)[key] ?? null, (item) => item.id);
  const filteredDocuments = documents.filter(
    (d) =>
      (!areaFilter || String(d.area) === areaFilter) &&
      [d.title, d.category, d.custodian, ...d.mappings.flatMap((mapping) => [mapping.requirement_title, mapping.requirement_code])]
        .join(" ").toLowerCase().includes(search.trim().toLowerCase()),
  );
  const sortedDocuments = sortRows(filteredDocuments, documentSort, (item, key) => ({
    newest: timeValue(item.created_at), name: item.title, type: item.category,
    area: item.area_title, uploader: item.versions[0]?.uploaded_by || "",
    date: timeValue(item.versions[0]?.uploaded_at), version: item.versions[0]?.number ?? 0,
  } as Record<string, string | number | null>)[key] ?? null, (item) => item.id);
  const filters = (
    <div className="filters">
      <div className="search-field">
        <Search size={19} />
        <input
          aria-label="Search records"
          placeholder={
            page === "documents"
              ? "Search documents, requirements, or custodians…"
              : "Search requirements or responsible office / person…"
          }
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <select
        aria-label="Filter by area"
        value={areaFilter}
        onChange={(e) => setAreaFilter(e.target.value)}
      >
        <option value="">All Areas</option>
        {areas.map((a) => (
          <option key={a.id} value={a.id}>
            {a.title}
          </option>
        ))}
      </select>
      {page === "requirements" && (
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="">All Statuses</option>
          {[
            "complete",
            "ready_for_completion_review",
            "for_verification",
            "needs_revision",
            "in_progress",
            "missing",
            "draft",
            "excluded",
          ].map((s) => (
            <option key={s} value={s}>
              {labels[s]}
            </option>
          ))}
        </select>
      )}
      {page === "requirements" && <label className="check overdue-filter"><input type="checkbox" checked={overdueOnly} onChange={(event) => setOverdueOnly(event.target.checked)} />Overdue only</label>}
      {page === "requirements" && !selectedCycle?.archived_at && <label className="check"><input type="checkbox" checked={showArchivedRequirements} onChange={(event) => { setShowArchivedRequirements(event.target.checked); setOverdueOnly(false); setDetail(null); }} />Archived requirements</label>}
    </div>
  );
  return (
    <div className="app-shell">
      <aside
        className={`sidebar ${mobile ? "open" : ""}`}
        onKeyDown={(event) => {
          if (event.key === "Escape" && mobile) {
            event.preventDefault();
            closeMobileNavigation();
          }
        }}
      >
        <div className="sidebar-brand">
          <img className="logo mabini-logo" src={mabiniLogoUrl} alt="" aria-hidden="true" />
          <div>
            <strong>MC Accreditation Hub</strong>
            <small>Graduate School</small>
          </div>
          <button
            className="mobile-only icon-button"
            ref={menuCloseButtonRef}
            aria-label="Close navigation"
            onClick={closeMobileNavigation}
          >
            <X />
          </button>
        </div>
        <div className="nav-label">MAIN</div>
        <nav id="primary-navigation" aria-label="Primary navigation">
          {nav.filter(([key]) => key !== "audit" || user.can_view_security_audit || user.assignments.some((a) => a.role === "coordinator")).map(([key, text, Icon]) => (
            <button
              key={key}
              className={page === key ? "active" : ""}
              aria-current={page === key ? "page" : undefined}
              onClick={() => navigate(key)}
            >
              <Icon size={19} />
              <span>{text}</span>
              {page === key && <i />}
            </button>
          ))}
        </nav>
        {user.is_staff && (
          <a
            className="admin-link"
            href={apiUrl("admin/")}
            target="_blank"
            rel="noreferrer"
          >
            Account Administration ↗
          </a>
        )}
        <div className="sidebar-user">
          <span className="avatar"><img src={mabiniLogoUrl} alt="" aria-hidden="true" /></span>
          <div>
            <strong>{user.name}</strong>
            <small>{user.assignments[0]?.role || "Administrator"}</small>
          </div>
          <button className="icon-button" title="Account security" aria-label="Account security" onClick={() => setSecurity(true)}>
            <KeyRound size={18} />
          </button>
          <button
            className="icon-button"
            title="Sign out"
            aria-label="Sign out"
            onClick={async () => {
              try {
                await post("auth/logout/", {});
                clearWorkspace();
                setUser(null);
                setCycles([]);
                setCycle("");
                setSessionMessage("");
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            <LogOut size={18} />
          </button>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <button
            className="mobile-only icon-button"
            aria-label="Open navigation"
            ref={menuButtonRef}
            aria-controls="primary-navigation"
            aria-expanded={mobile}
            onClick={() => setMobile(true)}
          >
            <Menu />
          </button>
          <div>
            <h2 ref={pageHeadingRef} tabIndex={-1} data-page-heading>{title}</h2>
            <p>{subtitles[page]}</p>
          </div>
          <div className="topbar-right">
            <Notifications key={user.id} onOpen={(item) => {
              const targetCycle = String(item.cycle_id);
              if (cycles.find(entry => entry.id === item.cycle_id)?.archived_at) setShowArchivedCycles(true);
              setNotificationTarget({ requirement: item.requirement_id, cycle: targetCycle });
              if (cycle !== targetCycle) setCycle(targetCycle);
            }} />
            {!!cycles.length && <>
            <select
              aria-label="Accreditation cycle"
              value={cycle}
              onChange={(e) => {
                const nextCycle = e.target.value;
                contextRef.current = { cycle: nextCycle, userId: user.id };
                requestGeneration.current += 1;
                invalidateSearch();
                invalidateReport();
                invalidateDetails();
                setAreas([]);
                setRequirements([]);
                setDocuments([]);
                setSubmissions([]);
                setPackages([]);
                setSummary(null);
                setRequirementSort(newestSort);
                setDocumentSort(newestSort);
                setPackageSort(newestSort);
                setSubmissionSort(newestSort);
                setReportSort(newestSort);
                setError("");
                setReportArea("");
                setAreaFilter("");
                setOverdueOnly(false);
                setReportOverdue(false);
                setReportArchived(Boolean(cycles.find((entry) => String(entry.id) === nextCycle)?.archived_at));
                setShowArchivedAreas(false);
                setShowArchivedRequirements(false);
                setCycle(nextCycle);
              }}
            >
              {visibleCycles.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title} {c.archived_at ? "(Archived)" : c.status === "closed" ? "(Closed)" : ""}
                </option>
              ))}
            </select>
            <label className="check"><input type="checkbox" checked={showArchivedCycles} onChange={(event) => { const show = event.target.checked; setShowArchivedCycles(show); if (!show && selectedCycle?.archived_at) setCycle(String(cycles.find((entry) => !entry.archived_at)?.id || "")); }} />Show archived cycles</label>
            </>}
            <span className="avatar"><img src={mabiniLogoUrl} alt="" aria-hidden="true" /></span>
          </div>
        </header>
        <main className="content">
          {page !== "archive" && selectedCycle?.is_demo && (
            <div className="demo-banner">
              <ShieldCheck size={16} />
              Demo cycle · Fictional requirements and evidence. For testing
              only.
            </div>
          )}
          {page !== "archive" && selectedCycle?.status === "closed" && !selectedCycle.archived_at && (
            <div className="demo-banner">
              Closed cycle · Records are read-only.
            </div>
          )}
          {page !== "archive" && selectedCycle?.archived_at && <div className="demo-banner">Archived cycle · Preserved records are read-only. Archived {dateTime(selectedCycle.archived_at)}. {selectedCycle.archive_reason}</div>}
          <ErrorBox error={error} />
          {notice && (
            <div className="notice" role="status">
              {notice}
              <button
                className="icon-button"
                aria-label="Dismiss message"
                onClick={() => setNotice("")}
              >
                <X size={16} />
              </button>
            </div>
          )}
          {loading && (
            <div className="loading-line" role="status">
              Updating records…
            </div>
          )}
          {page === "archive" && <ArchivePage key={user.id} refreshKey={archiveRevision} onRestore={(target) => setArchiveTransition({ ...target, action: "restore" })} />}
          {!cycles.length && page !== "archive" && (
            <div className="panel empty">
              <h2>No assigned accreditation cycles</h2>
              <p>
                An administrator must assign your account to a cycle or area.
              </p>
            </div>
          )}
          {cycle && (page === "dashboard" || page === "compliance") && (
            <>
              <div className="page-heading">
                <div>
                  <h1>
                    {page === "dashboard"
                      ? `Welcome, ${user.name.split(" ")[0]}.`
                      : "Compliance Monitoring"}
                  </h1>
                  <p>
                    {page === "dashboard"
                      ? `Graduate School Accreditation Dashboard — ${date(new Date().toISOString())}`
                      : "Track accreditation compliance across your authorized areas"}
                  </p>
                </div>
                <span className="compliance-label">
                  {percent(summary?.percentage ?? null)} Compliance
                </span>
              </div>
              <div className="stats primary-stats">
                {[
                  [
                    "📊",
                    percent(summary?.percentage ?? null),
                    "Overall Compliance",
                    "Your authorized areas",
                    "green",
                  ],
                  [
                    "📋",
                    summary?.total ?? 0,
                    "Total Requirements",
                    "Active and applicable",
                    "blue",
                  ],
                  [
                    "✅",
                    summary?.complete ?? 0,
                    "Completed",
                    "Certified by Coordinator",
                    "green",
                  ],
                  [
                    "🔎",
                    summary?.for_verification ?? 0,
                    "For Verification",
                    "Awaiting review",
                    "blue",
                  ],
                  [
                    "⚠️",
                    summary?.needs_revision ?? 0,
                    "Needs Revision",
                    "Needs attention",
                    "orange",
                  ],
                  [
                    "🔴",
                    summary?.missing ?? 0,
                    "Missing Evidence",
                    "No submitted evidence",
                    "red",
                  ],
                  [
                    "📁",
                    documents.length,
                    "Total Documents",
                    "Accessible in repository",
                    "purple",
                  ],
                ].map(([icon, value, label, hint, color]) => (
                  <div className="stat panel" key={String(label)}>
                    <span className="stat-icon">{icon}</span>
                    <strong className={String(color)}>{value}</strong>
                    <span>{label}</span>
                    <small>{hint}</small>
                  </div>
                ))}
              </div>
              <div className="workflow-stats" aria-label="Additional workflow statuses">
                <button type="button" className="workflow-stat panel overdue-drilldown" onClick={() => { navigate("requirements"); setStatusFilter("ready_for_completion_review"); }}>
                  <span className="stat-icon" aria-hidden="true">📋</span>
                  <div><strong className="purple">{summary?.ready_for_completion_review ?? 0}</strong>
                    <span>Ready for Completion Review</span>
                    <small>View requirements awaiting certification</small></div>
                </button>
                <div className="workflow-stat panel">
                  <span className="stat-icon" aria-hidden="true">📝</span>
                  <div><strong className="purple">{summary?.in_progress ?? 0}</strong>
                    <span>In Progress</span><small>Draft or reopened work</small></div>
                </div>
                <button type="button" className="workflow-stat panel overdue-drilldown" onClick={() => { navigate("requirements"); setOverdueOnly(true); }}>
                  <span className="stat-icon" aria-hidden="true">⏰</span>
                  <div><strong className="orange">{summary?.overdue_count ?? 0}</strong>
                    <span>Overdue</span><small>View incomplete requirements past their deadline</small></div>
                </button>
              </div>
              <div className="dashboard-grid">
                <section className="panel readiness">
                  <h3>Requirement Compliance</h3>
                  <div
                    className="donut"
                    style={{
                      background: `conic-gradient(#2861f4 ${(summary?.percentage || 0) * 3.6}deg, #f0f2f6 0deg)`,
                    }}
                  >
                    <div>
                      <strong>{percent(summary?.percentage ?? null)}</strong>
                      <small>
                        {summary?.percentage === null
                          ? "NOT AVAILABLE"
                          : "CERTIFIED"}
                      </small>
                    </div>
                  </div>
                  <p>
                    {summary?.complete || 0} of {summary?.total || 0} applicable
                    requirements complete
                  </p>
                  <small>Calculated from Coordinator-certified requirements.</small>
                </section>
                <section className="panel area-progress">
                  <div className="section-heading">
                    <h3>Accreditation Area Progress</h3>
                    <button className="link" onClick={() => navigate("areas")}>
                      View All Areas <ArrowRight size={16} />
                    </button>
                  </div>
                  {[...areas].sort((a, b) => b.id - a.id).map((a) => (
                    <button
                      className="area-progress-row"
                      key={a.id}
                      onClick={() => {
                        navigate("requirements");
                        setAreaFilter(String(a.id));
                      }}
                    >
                      <span>{a.icon}</span>
                      <div>
                        <div>
                          <span>{a.title}</span>
                          <strong className="green">
                            {percent(a.percentage)}
                          </strong>
                        </div>
                        <Progress value={a.percentage} label={`${a.title} compliance`} />
                      </div>
                    </button>
                  ))}
                </section>
              </div>
              <div className="panel formula">
                <h3>How compliance is calculated</h3>
                <p>{summary?.formula}</p>
                <small>
                  Every mandatory evidence item must have an approved, unexpired
                  submission. An assigned Coordinator must then certify the
                  requirement. Draft and non-applicable requirements are
                  excluded.
                </small>
              </div>
              {page === "dashboard" && (selectedCycle?.can_close || selectedCycle?.can_reopen || selectedCycle?.can_archive || selectedCycle?.can_restore) && (
                <section className="panel cycle-lifecycle">
                  <div>
                    <h3>Cycle lifecycle</h3>
                    <p>{selectedCycle.status === "active" ? "Closing makes all ordinary records read-only." : "Reopening allows authorized staff to resume work."}</p>
                  </div>
                  {(selectedCycle.can_close || selectedCycle.can_reopen) && <button className={selectedCycle.status === "active" ? "danger" : "secondary"} onClick={() => setCycleTransition(selectedCycle.status === "active" ? "close" : "reopen")}>
                    <LockKeyhole size={16} /> {selectedCycle.status === "active" ? "Close cycle" : "Reopen cycle"}
                  </button>}
                  {selectedCycle.can_archive && <button className="secondary" onClick={() => setArchiveTransition({ kind: "cycle", action: "archive", id: selectedCycle.id, title: selectedCycle.title })}>Archive cycle</button>}
                  {selectedCycle.can_restore && <button className="secondary" onClick={() => setArchiveTransition({ kind: "cycle", action: "restore", id: selectedCycle.id, title: selectedCycle.title })}>Restore cycle</button>}
                </section>
              )}
            </>
          )}
          {security && <PasswordChangeModal close={() => setSecurity(false)} changed={changed} />}
          {archiveTransition && <ArchiveTransitionModal target={archiveTransition} close={() => setArchiveTransition(null)} submit={transitionArchive} />}
          {cycleTransition && selectedCycle && <CycleTransitionModal cycle={selectedCycle} action={cycleTransition} close={() => setCycleTransition(null)} submit={transitionCycle} />}
          {areaForm && selectedCycle && <AreaForm cycle={selectedCycle.id} editing={areaForm === "new" ? null : areaForm} close={() => setAreaForm(null)} archive={() => { if (areaForm !== "new") { const target = areaForm; setAreaForm(null); setArchiveTransition({ kind: "area", action: "archive", id: target.id, title: target.title }); } }} saved={async () => { setAreaForm(null); await changed("Accreditation area saved."); }} />}
          {areaAccess && <AreaAccessForm area={areaAccess} close={() => setAreaAccess(null)} />}
          {areaComments && <AreaComments area={areaComments} canComment={!areaComments.archived_at && user.assignments.some((grant) => grant.role === "viewer" && grant.cycle_id === areaComments.cycle && (grant.area_id === null || grant.area_id === areaComments.id)) && selectedCycle?.status === "active" && !selectedCycle.archived_at} close={() => setAreaComments(null)} />}
          {page === "areas" && (
            <>
              <div className="page-heading">
                <div>
                  <h1>Accreditation Areas</h1>
                  <p>
                    {areas.length} areas in {selectedCycle?.title}
                  </p>
                </div>
                {canAddArea && <button className="primary" onClick={() => setAreaForm("new")}><Plus size={17} /> Add Area</button>}
              </div>
              <label className="check"><input type="checkbox" checked={showArchivedAreas} onChange={(event) => setShowArchivedAreas(event.target.checked)} />Show archived areas</label>
              <div className="area-grid">
                {[...areas].sort((a, b) => b.id - a.id).map((a) => (
                  <div className="area-card-shell" key={a.id}>
                  <button
                    className="panel area-card"
                    onClick={() => {
                      if (a.archived_at) setShowArchivedRequirements(true);
                      navigate("requirements");
                      setAreaFilter(String(a.id));
                    }}
                  >
                    <div className="area-card-top">
                      <span className="area-icon">{a.icon}</span>
                      <strong className="green">{percent(a.percentage)}</strong>
                    </div>
                    <h3>{a.title}</h3>
                    <small className="area-code">{a.code}</small>
                    {a.archived_at && <p><span className="badge archived">Archived</span> {a.archive_reason}</p>}
                    <p><strong>{a.total === 0 ? "N/A" : a.complete === a.total ? "Complete" : "In progress"}</strong></p>
                    <Progress value={a.percentage} label={`${a.title} compliance`} />
                    <div className="area-counts">
                      <div>
                        <b className="green">{a.complete}</b>
                        <small>Done</small>
                      </div>
                      <div>
                        <b className="blue">{a.for_verification}</b>
                        <small>Review</small>
                      </div>
                      <div>
                        <b className="red">{a.missing}</b>
                        <small>Missing</small>
                      </div>
                    </div>
                    <small>
                      {a.total} applicable requirements · {a.needs_revision} need revision
                    </small>
                  </button>
                  {a.can_manage && <div className="area-card-actions">
                    <button className="secondary" onClick={() => setAreaForm(a)}><Pencil size={15} /> Edit</button>
                    {canAddArea && <button className="secondary" onClick={() => setAreaAccess(a)}>Assign users</button>}
                    {a.can_delete && <button className="danger" onClick={() => void deleteArea(a)}><Trash2 size={15} /> Delete</button>}
                  </div>}
                  {a.can_restore && <div className="area-card-actions"><button className="secondary" onClick={() => setArchiveTransition({ kind: "area", action: "restore", id: a.id, title: a.title })}>Restore area</button></div>}
                  <div className="area-card-actions"><button className="secondary" onClick={() => setAreaComments(a)}>Area comments</button></div>
                  </div>
                ))}
              </div>
            </>
          )}
          {page === "requirements" && !detail && (
            <>
              {detailOrigin && "document" in detailOrigin && (
                <button className="link back" onClick={() => void openDocument(detailOrigin.document)}><ArrowLeft size={17} /> Back to document</button>
              )}
              <div className="page-heading">
                <div>
                  <h1>Accreditation Requirements</h1>
                  <p>{filteredRequirements.length} requirements found</p>
                </div>
                {canManage && (
                  <button
                    className="primary"
                    onClick={() => {
                      setEditing(null);
                      setRequirementForm(true);
                    }}
                  >
                    <Plus size={17} />
                    Add Requirement
                  </button>
                )}
              </div>
              {filters}
              <div className="panel table-wrap">
                <table>
                  <thead>
                    <tr>
                      <SortHeader label="Requirement" field="requirement" sort={requirementSort} onSort={(key) => setRequirementSort((old) => nextSort(old, key))} />
                      <SortHeader label="Accreditation Area" field="area" sort={requirementSort} onSort={(key) => setRequirementSort((old) => nextSort(old, key))} />
                      <SortHeader label="Evidence" field="evidence" sort={requirementSort} onSort={(key) => setRequirementSort((old) => nextSort(old, key))} />
                      <SortHeader label="Responsible" field="responsible" sort={requirementSort} onSort={(key) => setRequirementSort((old) => nextSort(old, key))} />
                      <SortHeader label="Status" field="status" sort={requirementSort} onSort={(key) => setRequirementSort((old) => nextSort(old, key))} />
                      <SortHeader label="Deadline" field="deadline" sort={requirementSort} onSort={(key) => setRequirementSort((old) => nextSort(old, key))} />
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {sortedRequirements.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <strong>{r.title}</strong>
                          <small>
                            {r.code} · {r.description || "No description"}
                          </small>
                        </td>
                        <td>
                          {r.icon} {r.area_title}
                        </td>
                        <td>
                          <span>
                            {r.approved_items}/{r.required_items}
                          </span>
                          <Progress
                            value={
                              r.required_items
                                ? (100 * r.approved_items) / r.required_items
                                : 0
                            }
                            label={`${r.code} evidence coverage`}
                          />
                        </td>
                        <td>{r.responsible}</td>
                        <td>
                          <Badge status={r.status} /> {r.overdue && <span className="badge overdue">Overdue</span>} {r.archived_at || selectedCycle?.archived_at ? <span className="badge archived">Archived</span> : null}
                        </td>
                        <td>{date(r.deadline)}</td>
                        <td>
                          <button
                            className="link"
                            onClick={() => void openRequirement(r.id, detailOrigin && "document" in detailOrigin ? detailOrigin.document : undefined)}
                          >
                            View <ArrowRight size={16} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!filteredRequirements.length && (
                  <div className="empty">
                    No requirements match your filters.
                  </div>
                )}
              </div>
            </>
          )}
          {page === "requirements" && detail && (
            <>
              <div className="actions">
                {detailOrigin && "document" in detailOrigin && (
                  <button className="link back" onClick={() => void openDocument(detailOrigin.document)}><ArrowLeft size={17} /> Back to document</button>
                )}
                <button className="link back" onClick={() => setDetail(null)}><ArrowLeft size={17} /> All requirements</button>
              </div>
              <div className="page-heading">
                <div>
                  <h1>{detail.title}</h1>
                  <p>
                    {detail.code} · {detail.area_title}
                  </p>
                </div>
                {detail.can_manage && (
                  <button
                    className="secondary"
                    onClick={() => {
                      setEditing(detail);
                      setRequirementForm(true);
                    }}
                  >
                    Edit Requirement
                  </button>
                )}
                {detail.can_archive && <button className="secondary" onClick={() => setArchiveTransition({ kind: "requirement", action: "archive", id: detail.id, title: detail.title })}>Archive requirement</button>}
                {detail.can_restore && <button className="secondary" onClick={() => setArchiveTransition({ kind: "requirement", action: "restore", id: detail.id, title: detail.title })}>Restore requirement</button>}
              </div>
              <div className="panel requirement-summary">
                <Badge status={detail.status} /> {detail.overdue && <span className="badge overdue">Overdue</span>} {(detail.archived_at || selectedCycle?.archived_at) && <span className="badge archived">Archived</span>}
                <p>{detail.description}</p>
                <div className="metadata">
                  <span>
                    Responsible <strong>{detail.responsible}</strong>
                  </span>
                  <span>
                    Deadline <strong>{date(detail.deadline)}</strong>
                  </span>
                  <span>
                    Approved evidence{" "}
                    <strong>
                      {detail.approved_items} / {detail.required_items}
                    </strong>
                  </span>
                </div>
                {detail.archived_at && <p>Archived {dateTime(detail.archived_at)}. Reason: {detail.archive_reason}</p>}
                {!detail.applicable && (
                  <p>Exclusion reason: {detail.exclusion_reason}</p>
                )}
              </div>
              <section className="panel">
                <div className="section-heading">
                  <div>
                    <h2>Assigned contributors</h2>
                    <p>Only these active, area-authorized users may submit new evidence.</p>
                  </div>
                  {detail.can_assign && <button className="secondary" onClick={() => setAssignmentRequirement(detail)}>Manage assignments</button>}
                </div>
                {detail.assignments?.length ? <div className="metadata">{detail.assignments.map((assignment) => <span key={assignment.id}><strong>{assignment.name}</strong> <small>assigned by {assignment.assigned_by}</small></span>)}</div> : <p className="muted">No active assignee. Contributors cannot upload, map, or submit new evidence until a scoped Coordinator assigns one.</p>}
              </section>
              {detail.status === "ready_for_completion_review" && (
                <section className="panel completion-review" aria-live="polite">
                  <div>
                    <h2>Ready for Completion Review</h2>
                    <p>
                      All mandatory evidence is approved and current. An assigned
                      Coordinator must certify this requirement before it counts
                      toward compliance.
                    </p>
                  </div>
                  {detail.can_complete && (
                    <button
                      className="primary"
                      onClick={() =>
                        setCertification({
                          requirement: detail,
                          outcome: "complete",
                        })
                      }
                    >
                      Mark Complete
                    </button>
                  )}
                </section>
              )}
              {detail.status === "complete" && detail.can_reopen && (
                <section className="panel completion-review">
                  <div>
                    <h2>Coordinator certification recorded</h2>
                    <p>
                      This requirement counts toward compliance until an assigned
                      Coordinator reopens it with a rationale.
                    </p>
                  </div>
                  <button
                    className="secondary"
                    onClick={() =>
                      setCertification({
                        requirement: detail,
                        outcome: "reopened",
                      })
                    }
                  >
                    Reopen Requirement
                  </button>
                </section>
              )}
              {detail.legacy_certification && (
                <section className="panel completion-review">
                  <div><h2>Legacy completion — evidence not pinned</h2><p>This historical decision is preserved but excluded from the compliance count. A Coordinator may re-certify it against selected approved evidence and a current criteria snapshot.</p></div>
                  {detail.can_reopen && <button className="secondary" onClick={() => setCertification({ requirement: detail, outcome: "reopened" })}>Reopen Requirement</button>}
                </section>
              )}
              {!!detail.archive_history?.length && <section className="panel"><h2>Archive history</h2>{detail.archive_history.map((event, index) => <p key={index}>{event.action === "requirement_archived" ? "Archived" : "Restored"} by {event.actor} on {dateTime(event.created_at)} · {event.reason}</p>)}</section>}
              <section className="panel certification-history">
                <div className="section-heading">
                  <div>
                    <h2>Completion certification history</h2>
                    <p>Coordinator decisions are permanent audit records.</p>
                  </div>
                </div>
                {detail.certifications?.length ? (
                  <div className="certification-list">
                    {detail.certifications.map((entry: Certification) => (
                      <article className="certification-entry" key={entry.id}>
                        <Badge status={entry.outcome} />
                        <div>
                          <strong>
                            {entry.outcome === "complete"
                              ? "Marked complete"
                              : "Reopened requirement"}
                          </strong>
                          <span>
                            {entry.coordinator} · {dateTime(entry.created_at)}
                          </span>
                          <p>{entry.rationale}</p>
                          {entry.legacy && <p><strong>Legacy: no selected evidence or criteria snapshot; excluded from the compliance count.</strong></p>}
                          {entry.criteria_snapshot && <div><p>Criteria revision {entry.criteria_snapshot.revision} · {entry.criteria_snapshot.code} · {entry.criteria_snapshot.title} · {entry.criteria_snapshot.instrument}: {entry.criteria_snapshot.description || "No general criteria"}</p>
                            {entry.criteria_snapshot.items.map((item) => <p key={item.id}>{item.label}{item.mandatory ? " (mandatory)" : ""}: {item.criteria || "No item criteria"}</p>)}</div>}
                          {entry.evidence.map((evidence) => <p key={evidence.submission}>Selected submission #{evidence.submission} · {evidence.item_label} · {evidence.document_title} · {evidence.original_name} · version {evidence.version_number} (#{evidence.version}) · SHA-256 {evidence.checksum} · submission criteria {evidence.submission_criteria_revision ?? "legacy unknown"}</p>)}
                          {entry.packages?.map((packageLink) => <div key={packageLink.package}><p>Selected package attempt {packageLink.attempt} · criteria revision {packageLink.criteria_revision}</p>
                            {packageLink.items.map((item) => <p key={item.mapping}>{item.item_label} · {item.original_name} · version {item.version_number} · SHA-256 {item.checksum}</p>)}</div>)}
                        </div>
                      </article>
                    ))}
                  </div>
                ) : (
                  <div className="empty certification-empty">
                    No Coordinator certification has been recorded yet.
                  </div>
                )}
              </section>
              <section className="panel"><h2>Applicability history</h2>
                {!detail.applicability_history?.length && <p className="muted">Legacy applicability state: no recorded decision history is available.</p>}
                {detail.applicability_history?.map((entry) => <p key={entry.id}>{entry.applicable ? "Applicable" : "Not applicable"} · {entry.coordinator} · {dateTime(entry.created_at)} · {entry.reason}</p>)}
              </section>
              <div className="section-heading">
                <h2>Evidence checklist</h2>
                <button className="secondary" onClick={() => browseRelated("documents", detail.area, { requirement: detail.id })}><Folder size={16} /> Browse Evidence Repository</button>
              </div>
              {detail.items?.map((item) => (
                <section className="panel evidence-item" key={item.id}>
                  <div className="section-heading">
                    <div>
                      <h3>
                        {item.label}{" "}
                        {item.mandatory && (
                          <small className="muted">Required</small>
                        )}
                      </h3>
                      <p>
                        {item.criteria ||
                          "Review against the requirement description."}
                      </p>
                    </div>
                    <Badge status={item.status} />
                  </div>
                  {item.mappings.map((m) => (
                    <div className="mapping" key={m.id}>
                      <div className="section-heading">
                        {documents.some((doc) => doc.id === m.document) ? (
                          <button className="link" onClick={() => void openDocument(m.document, detail.id)}><FileText size={16} /> {m.document_title}</button>
                        ) : <strong>{m.document_title}</strong>}
                        {detail.can_upload &&
                          documents.find((d) => d.id === m.document)
                            ?.can_upload && (
                            <button
                              className="link"
                              onClick={() =>
                                setUpload({
                                  doc: documents.find(
                                    (d) => d.id === m.document,
                                  ),
                                  item,
                                  requirement: detail.id,
                                  area: detail.area,
                                })
                              }
                            >
                              Upload new version
                            </button>
                          )}
                      </div>
                      {documents.find((d) => d.id === m.document)?.versions.map((version) => <div className="submission-line" key={version.id}>
                        <div><strong>{version.original_name}</strong><small>Version {version.number} · {version.uploaded_by} · {date(version.uploaded_at)}</small></div>
                        <div className="actions">
                          {canPreview(version) && <button className="link" onClick={() => setPreviewVersion(version)}>Preview</button>}
                          <a className="link" href={apiUrl(`document-versions/${version.id}/download/`)}>Download</a>
                          {detail.can_upload && !detail.packages?.length && documents.find((d) => d.id === m.document)?.can_upload && !m.submissions.some((s) => s.version === version.id) && <button className="secondary" onClick={() => void submitEvidence(m.id, version.id)}>Submit for review</button>}
                        </div>
                      </div>)}
                      {m.submissions.length === 0 ? (
                        <p className="muted">Mapped, not yet submitted.</p>
                      ) : (
                        m.submissions.map((s) => (
                          <div className="submission-line" key={s.id}>
                            <div>
                              <strong>Version {s.version_number}</strong>{" "}
                              <Badge status={s.status} />{" "}
                              {!s.current && <small>Historical</small>}
                              <small>
                                {s.submitted_by} · {date(s.submitted_at)}
                              </small>
                              {s.decision && (
                                <p className="review-comment">
                                  {s.decision.reviewer}:{" "}
                                  {s.decision.comment || "Approved"}{" "}
                                </p>
                              )}
                            </div>
                            <div className="actions">
                              <a
                                className="link"
                                href={apiUrl(`document-versions/${s.version}/download/`)}
                              >
                                Download
                              </a>
                              {s.can_review && (
                                <button
                                  className="secondary"
                                  onClick={() => setReview(s)}
                                >
                                  Review
                                </button>
                              )}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  ))}
                  {detail.can_upload && (
                    <div className="actions">
                      <button
                        className="secondary"
                        onClick={() => setUpload({ item, requirement: detail.id, area: detail.area })}
                      >
                        <Upload size={16} />
                        Upload evidence
                      </button>
                      <button
                        className="link"
                        onClick={() => setMappingItem(item)}
                      >
                        Use existing document
                      </button>
                    </div>
                  )}
                </section>
              ))}
            </>
          )}
          {page === "documents" && !docDetail && (
            <>
              {detailOrigin && "requirement" in detailOrigin && (
                <button className="link back" onClick={() => void openRequirement(detailOrigin.requirement)}><ArrowLeft size={17} /> Back to requirement</button>
              )}
              <div className="page-heading">
                <div>
                  <h1>Evidence Repository</h1>
                  <p>
                    Digital repository of accreditation evidence and supporting
                    documents
                  </p>
                </div>
                {areas.some((a) => a.can_upload) && (
                  <button className="primary" onClick={() => setUpload({})}>
                    <Plus size={17} />
                    Upload Document
                  </button>
                )}
              </div>
              {filters}
              <div className="panel table-wrap">
                <table>
                  <thead>
                    <tr>
                      <SortHeader label="Document Name" field="name" sort={documentSort} onSort={(key) => setDocumentSort((old) => nextSort(old, key))} />
                      <SortHeader label="Type" field="type" sort={documentSort} onSort={(key) => setDocumentSort((old) => nextSort(old, key))} />
                      <SortHeader label="Area" field="area" sort={documentSort} onSort={(key) => setDocumentSort((old) => nextSort(old, key))} />
                      <SortHeader label="Uploaded By" field="uploader" sort={documentSort} onSort={(key) => setDocumentSort((old) => nextSort(old, key))} />
                      <SortHeader label="Date" field="date" sort={documentSort} onSort={(key) => setDocumentSort((old) => nextSort(old, key))} />
                      <SortHeader label="Version" field="version" sort={documentSort} onSort={(key) => setDocumentSort((old) => nextSort(old, key))} />
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedDocuments.map((d) => {
                      const v = d.versions[0];
                      return (
                        <tr key={d.id}>
                          <td>
                            <div className="document-name">
                              <span className="file-icon">
                                {v?.original_name
                                  .split(".")
                                  .pop()
                                  ?.toUpperCase() || "FILE"}
                              </span>
                              <strong>{d.title}</strong>
                            </div>
                          </td>
                          <td>{d.category}</td>
                          <td>{d.area_title}</td>
                          <td>{v?.uploaded_by}</td>
                          <td>{v && date(v.uploaded_at)}</td>
                          <td>v{v?.number}.0</td>
                          <td>
                            <div className="actions">
                              <button
                                className="link"
                                onClick={() => void openDocument(d.id, detailOrigin && "requirement" in detailOrigin ? detailOrigin.requirement : undefined)}
                              >
                                View
                              </button>
                              {v && (
                                <a className="link" href={v.download_url}>
                                  Download
                                </a>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {!filteredDocuments.length && (
                  <div className="empty">
                    No documents yet. Upload supporting evidence to get started.
                  </div>
                )}
              </div>
            </>
          )}
          {page === "documents" && docDetail && (
            <>
              <div className="actions">
                {detailOrigin && "requirement" in detailOrigin && (
                  <button className="link back" onClick={() => void openRequirement(detailOrigin.requirement)}><ArrowLeft size={17} /> Back to requirement</button>
                )}
                <button className="link back" onClick={() => setDocDetail(null)}><ArrowLeft size={17} /> All documents</button>
              </div>
              <div className="page-heading">
                <div>
                  <h1>{docDetail.title}</h1>
                  <p>
                    {docDetail.category} · {docDetail.area_title}
                  </p>
                  <p className="muted">Steward: <strong>{docDetail.steward || "Unassigned legacy document"}</strong></p>
                </div>
                {docDetail.can_upload && (
                  <button
                    className="primary"
                    onClick={() => setUpload({ doc: docDetail })}
                  >
                    <Plus size={17} />
                    New Version
                  </button>
                )}
              </div>
              {docDetail.can_delegate_stewardship && <div className="actions"><button className="secondary" onClick={() => setStewardshipDocument(docDetail)}>Delegate stewardship</button></div>}
              <section className="panel">
                <div className="section-heading">
                  <h3>Linked requirements</h3>
                  <button className="secondary" onClick={() => browseRelated("requirements", docDetail.area, { document: docDetail.id })}><List size={16} /> Browse requirements</button>
                </div>
                {docDetail.mappings.length ? docDetail.mappings.map((mapping) => (
                  <div className="version-row" key={mapping.id}>
                    <div>
                      {mapping.requirement ? (
                        <button className="link" onClick={() => void openRequirement(mapping.requirement!, docDetail.id)}>{mapping.requirement_code} · {mapping.requirement_title}</button>
                      ) : <strong>{mapping.submissions[0]?.requirement_title || "Evidence item"}</strong>}
                      <small>{mapping.item_label || mapping.submissions[0]?.item_label || `Item ${mapping.item}`}</small>
                    </div>
                    {mapping.submissions[0] && <Badge status={mapping.submissions[0].status} />}
                  </div>
                )) : <p className="muted">No linked requirements to display.</p>}
              </section>
              {docDetail.versions[0] && canPreview(docDetail.versions[0]) && (
                <section className="panel" aria-label="Document preview">
                  <h2>Document preview · v{docDetail.versions[0].number}</h2>
                  <EvidencePreview version={docDetail.versions[0]} />
                </section>
              )}
              {docDetail.versions[0] && !["application/pdf", "image/jpeg", "image/png"].includes(docDetail.versions[0].content_type) && (
                <p className="muted">This file type does not support in-browser preview. Download the file to view it.</p>
              )}
              <section className="panel">
                <h3>Document version history</h3>
                <p className="muted">
                  Uploading a draft does not replace approved evidence. Submit
                  the new version to each requirement that needs it.
                </p>
                {docDetail.versions.map((v) => (
                  <div className="version-row" key={v.id}>
                    <span className="file-icon">v{v.number}</span>
                    <div>
                      <strong>{v.original_name}</strong>
                      <small>
                        {v.uploaded_by} · {date(v.uploaded_at)} ·{" "}
                        {(v.size / 1024).toFixed(1)} KB
                      </small>
                      <small>
                        Valid until:{" "}
                        {v.valid_until ? date(v.valid_until) : "No expiry"}
                      </small>
                      <details>
                        <summary>File checksum</summary>
                        <code>{v.checksum}</code>
                      </details>
                    </div>
                    <div className="actions">
                      {["application/pdf", "image/jpeg", "image/png"].includes(v.content_type) && (
                        <a className="link" href={apiUrl(`document-versions/${v.id}/preview/`)} target="_blank" rel="noreferrer">View</a>
                      )}
                      <a className="link" href={apiHref(v.download_url)}>
                        <Download size={17} />
                        Download
                      </a>
                    </div>
                  </div>
                ))}
              </section>
            </>
          )}
          {page === "reviews" && (
            <>
              <div className="page-heading">
                <div>
                  <h1>Evidence Verification</h1>
                  <p>
                    {packages.filter((attempt) => attempt.status === "submitted").length + currentSubmissions.filter((s) => s.status === "pending").length} submissions awaiting review
                  </p>
                </div>
              </div>
              <div className="panel table-wrap"><h2>Requirement packages</h2>
                <p className="muted">Custodians must submit a package before review. Reviewers cannot review their own evidence. Select Review package to approve it or request revisions.</p>
                <table><thead><tr>
                  <SortHeader label="Requirement" field="requirement" sort={packageSort} onSort={(key) => setPackageSort((old) => nextSort(old, key))} />
                  <SortHeader label="Attempt" field="attempt" sort={packageSort} onSort={(key) => setPackageSort((old) => nextSort(old, key))} />
                  <SortHeader label="Submitted by" field="owner" sort={packageSort} onSort={(key) => setPackageSort((old) => nextSort(old, key))} />
                  <SortHeader label="Status" field="status" sort={packageSort} onSort={(key) => setPackageSort((old) => nextSort(old, key))} /><th>Actions</th></tr></thead>
                  <tbody>{sortedPackages.map((attempt) => <tr key={attempt.id}><td>{attempt.requirement_title}</td><td>#{attempt.number} · {attempt.items.length} pinned versions</td><td>{attempt.owner}</td><td><Badge status={attempt.status} /></td>
                    <td>{attempt.can_review ? <button className="primary" onClick={() => setPackageReview(attempt)}>Review package</button> : <button className="link" onClick={() => void openRequirement(attempt.requirement)}>View history</button>}</td></tr>)}</tbody>
                </table>{!packages.length && <p className="muted">Submitted packages will appear here.</p>}
              </div>
              <div className="panel table-wrap">
                <h2>Legacy item-level submissions</h2>
                <table>
                  <thead>
                    <tr>
                      <SortHeader label="Evidence" field="evidence" sort={submissionSort} onSort={(key) => setSubmissionSort((old) => nextSort(old, key))} />
                      <SortHeader label="Requirement" field="requirement" sort={submissionSort} onSort={(key) => setSubmissionSort((old) => nextSort(old, key))} />
                      <SortHeader label="Submitted By" field="submitter" sort={submissionSort} onSort={(key) => setSubmissionSort((old) => nextSort(old, key))} />
                      <SortHeader label="Status" field="status" sort={submissionSort} onSort={(key) => setSubmissionSort((old) => nextSort(old, key))} />
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedSubmissions.map((s) => (
                      <tr key={s.id}>
                        <td>
                          <strong>{s.document_title}</strong>
                          <small>
                            Version {s.version_number} · {s.item_label}
                          </small>
                        </td>
                        <td>{s.requirement_title}</td>
                        <td>
                          {s.submitted_by}
                          <small>{date(s.submitted_at)}</small>
                        </td>
                        <td>
                          <Badge status={s.status} />
                        </td>
                        <td>
                          <div className="actions">
                            {s.can_review ? (
                              <button
                                className="primary"
                                onClick={() => setReview(s)}
                              >
                                Review
                              </button>
                            ) : (
                              <button
                                className="link"
                                onClick={() => openRequirement(s.requirement)}
                              >
                                View details
                              </button>
                            )}
                            <a
                              className="link"
                              href={apiUrl(`document-versions/${s.version}/download/`)}
                            >
                              Download
                            </a>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!currentSubmissions.length && (
                  <div className="empty">
                    Submitted evidence will appear here.
                  </div>
                )}
              </div>
            </>
          )}
          {page === "search" && (
            <>
              <div className="page-heading">
                <div>
                  <h1>Search</h1>
                  <p>Search requirement and document metadata in your authorized areas.</p>
                </div>
              </div>
              <form className="panel report-controls" onSubmit={runSearch}>
                <label>
                  Search records
                  <div className="search-field">
                    <Search size={19} />
                    <input
                      aria-label="Search all authorized records"
                      value={searchTerm}
                      onChange={(e) => { invalidateSearch(); setSearchTerm(e.target.value); }}
                      placeholder="Requirement, evidence title, area, office..."
                      required
                    />
                  </div>
                </label>
                <button className="primary" disabled={searchLoading}>
                  {searchLoading ? "Searching…" : "Search"}
                </button>
              </form>
              <ErrorBox error={searchError} />
              {searchResults && (
                <div className="search-results">
                  <section className="panel">
                    <h2>Requirements</h2>
                    {searchResults.requirements.length ? searchResults.requirements.map((result) => (
                      <button className="search-result" key={result.id} onClick={() => openRequirement(result.id)}>
                        <div><strong>{result.title}</strong><span>{result.code} · {result.area}</span></div>
                        <Badge status={result.status} />
                      </button>
                    )) : <div className="empty">No matching requirements in your authorized scope.</div>}
                    {searchResults.next_requirements && <button className="secondary" disabled={searchLoading}
                      onClick={() => void loadMoreSearch("requirements")}>Load more requirements</button>}
                  </section>
                  <section className="panel">
                    <h2>Evidence documents</h2>
                    {searchResults.documents.length ? searchResults.documents.map((result) => (
                      <button className="search-result" key={result.id} onClick={() => void openDocument(result.id)}>
                        <div><strong>{result.title}</strong><span>{result.category} · {result.area}</span></div>
                        <ArrowRight size={18} />
                      </button>
                    )) : <div className="empty">No matching documents in your authorized scope.</div>}
                    {searchResults.next_documents && <button className="secondary" disabled={searchLoading}
                      onClick={() => void loadMoreSearch("documents")}>Load more documents</button>}
                  </section>
                </div>
              )}
              {!searchResults && !searchLoading && !searchError && (
                <div className="empty">Enter a term to search only records you can access.</div>
              )}
            </>
          )}
          {page === "reports" && (
            <>
              <div className="page-heading report-heading">
                <div>
                  <h1>Compliance Report</h1>
                  <p>Printable readiness report for {selectedCycle?.title || "your selected cycle"}.</p>
                </div>
                <div className="actions no-print">
                  {reportReady ? <a className="secondary" href={apiUrl(`reports/compliance/?cycle=${cycle}${reportArea ? `&area=${reportArea}` : ""}${reportStatus ? `&status=${reportStatus}` : ""}${reportOverdue ? "&overdue=1" : ""}${reportArchived ? "&archived=1" : ""}&sort=${reportSort.key}&direction=${reportSort.direction}&download=csv`)}>
                    <Download size={16} /> Export CSV
                  </a> : <button className="secondary" type="button" disabled><Download size={16} /> Export CSV</button>}
                  <button className="primary" disabled={!reportReady} onClick={() => { if (reportReady) window.print(); }}><Printer size={16} /> Print report</button>
                </div>
              </div>
              <section className="panel report-controls no-print">
                <label>Area
                  <select value={reportArea} onChange={(e) => { invalidateReport(); setReportArea(e.target.value); }}>
                    <option value="">All authorized areas</option>
                    {areas.map((area) => <option key={area.id} value={area.id}>{area.title}</option>)}
                  </select>
                </label>
                <label>Status
                  <select value={reportStatus} onChange={(e) => { invalidateReport(); setReportStatus(e.target.value); }}>
                    <option value="">All statuses</option>
                    {["complete", "for_verification", "needs_revision", "ready_for_completion_review", "in_progress", "missing", "draft", "excluded"].map((status) => <option key={status} value={status}>{labels[status]}</option>)}
                  </select>
                </label>
                <label className="check"><input type="checkbox" checked={reportOverdue} onChange={(event) => { invalidateReport(); setReportOverdue(event.target.checked); }} />Overdue only</label>
                <label className="check"><input type="checkbox" checked={reportArchived} onChange={(event) => { invalidateReport(); setReportArchived(event.target.checked); }} />Archived records</label>
              </section>
              <ErrorBox error={reportError} />
              {reportLoading && <div className="loading-line">Updating report…</div>}
              {reportReady && report && <section className="report-print">
                <section className="panel report-provenance">
                  <h2>{report.cycle?.title || "All authorized cycles"}</h2>
                  <p><strong>Instrument:</strong> {report.cycle?.instrument || "Multiple cycles"}</p>
                  <p><strong>Readiness population:</strong> {report.population_label}</p>
                  <p><strong>Authorized scope:</strong> {report.scope} — {report.authorized_areas.map((area) => `${area.code} ${area.title}`).join("; ") || "No authorized areas"}</p>
                  <p><strong>Selected filters:</strong> Area: {report.selected_filters.area || "All authorized areas"}; status: {report.selected_filters.status ? labels[report.selected_filters.status] || report.selected_filters.status : "All statuses"}; overdue: {report.selected_filters.overdue ? "Overdue only" : "All deadlines"}; archive: {report.selected_filters.archived ? "Archived records" : "Current records"}</p>
                  <p><strong>Readiness:</strong> {report.numerator} complete / {report.denominator} active applicable; {report.excluded} excluded; {report.overdue_count} overdue. {report.filtered_row_count} displayed rows.</p>
                  <p><strong>Formula:</strong> {report.formula} (version {report.formula_version})</p>
                  <p><strong>Calculated:</strong> {reportDateTime(report.calculated_at)} ({report.timezone})</p>
                </section>
                <div className="report-summary">
                  <div className="panel"><strong>{percent(report.percentage)}</strong><span>Readiness for selected cycle/area</span></div>
                  <div className="panel"><strong>{report.complete}</strong><span>Completed</span></div>
                  <div className="panel"><strong>{report.total}</strong><span>Applicable requirements</span></div>
                  <div className="panel"><strong>{report.ready_for_completion_review}</strong><span>Ready for review</span></div>
                  <div className="panel"><strong>{report.overdue_count}</strong><span>Overdue</span></div>
                </div>
                <section className="panel table-wrap">
                  <div className="report-meta"><span>{report.filtered_row_count} displayed rows</span><span>Calculated {reportDateTime(report.calculated_at)} ({report.timezone})</span></div>
                  <table>
                    <thead><tr>{([ ["Area", "area"], ["Code", "code"], ["Requirement", "requirement"], ["Responsible", "responsible"], ["Evidence", "evidence"], ["Status", "status"], ["Deadline", "deadline"] ] as const).map(([label, field]) =>
                      <SortHeader key={field} label={label} field={field} sort={reportSort} onSort={(key) => setReportSort((old) => nextSort(old, key))} />)}</tr></thead>
                    <tbody>{report.rows.map((row) => <tr key={row.id}><td>{row.area}</td><td>{row.code}</td><td><strong>{row.title}</strong></td><td>{row.responsible}</td><td>{row.approved_items}/{row.required_items}</td><td><Badge status={row.status} /> {row.overdue && <span className="badge overdue">Overdue</span>} {row.archived && <span className="badge archived">Archived</span>}</td><td>{date(row.deadline)}</td></tr>)}</tbody>
                  </table>
                  {!report.rows.length && <div className="empty">No requirements match this report filter.</div>}
                </section>
                <p className="report-formula">Internal preparation measure only. Status, overdue, and archive filters change displayed rows, not the current readiness denominator.</p>
              </section>}
            </>
          )}
          {page === "audit" && <AuditTrail key={`${user.id}:${cycle}`} cycle={cycle} security={user.can_view_security_audit} />}
          <footer className="content-footer">
            MC Accreditation Hub · Graduate School of Mabini Colleges, Inc.
          </footer>
        </main>
      </div>
      {page === "requirements" && detail && previewVersion && (
        <Modal title={previewVersion.original_name} close={() => setPreviewVersion(null)}>
          <div className="requirement-file-preview"><EvidencePreview version={previewVersion} /></div>
        </Modal>
      )}
      {requirementForm && (
        <RequirementForm
          areas={areas.filter((a) => a.can_manage)}
          editing={editing}
          close={() => setRequirementForm(false)}
          saved={async () => {
            setRequirementForm(false);
            if (!editing) { setRequirementSort(newestSort); setReportSort(newestSort); }
            await changed("Requirement saved.");
          }}
        />
      )}
      {upload && (
        <UploadForm
          context={upload}
          requirements={requirements.filter((r) => r.can_upload)}
          close={() => setUpload(null)}
          saved={async (message) => {
            setUpload(null);
            if (!upload.doc) setDocumentSort(newestSort);
            await changed(message);
          }}
        />
      )}
      {mappingItem && (
        <MappingForm
          item={mappingItem}
          documents={documents.filter((document) => document.area === detail?.area)}
          preferredDocument={detailOrigin && "document" in detailOrigin ? detailOrigin.document : undefined}
          close={() => setMappingItem(null)}
          saved={async () => {
            setMappingItem(null);
            await changed("Evidence linked to the requirement.");
          }}
        />
      )}
      {packageEditor && <PackageEditor requirement={packageEditor.requirement} draft={packageEditor.draft} close={() => setPackageEditor(null)} saved={async () => { setPackageEditor(null); await changed("Package draft saved."); }} />}
      {packageReview && <PackageReviewForm attempt={packageReview} close={() => setPackageReview(null)} saved={async () => { setPackageReview(null); await changed("Package review recorded."); }} />}
      {assignmentRequirement && <AssignmentForm requirement={assignmentRequirement} close={() => setAssignmentRequirement(null)} saved={async () => { setAssignmentRequirement(null); await changed("Requirement assignments updated."); }} />}
      {stewardshipDocument && <StewardshipForm document={stewardshipDocument} close={() => setStewardshipDocument(null)} saved={async () => { setStewardshipDocument(null); await changed("Document stewardship updated."); }} />}
      {review && (
        <ReviewForm
          submission={review}
          close={() => setReview(null)}
          saved={async () => {
            setReview(null);
            await changed("Review recorded. Compliance has been recalculated.");
          }}
        />
      )}
      {certification && (
        <CertificationForm
          requirement={certification.requirement}
          outcome={certification.outcome}
          close={() => setCertification(null)}
          saved={async () => {
            setCertification(null);
            await changed(
              certification.outcome === "complete"
                ? "Requirement marked complete. Compliance has been recalculated."
                : "Requirement reopened. Compliance has been recalculated.",
            );
          }}
        />
      )}
    </div>
  );
}

type AreaUserRoles = Record<number, string>;
function AreaUserRoleSelector({ candidates, roles, setRoles }: { candidates: AssignmentCandidate[]; roles: AreaUserRoles; setRoles: React.Dispatch<React.SetStateAction<AreaUserRoles>> }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const selected = candidates.filter((user) => roles[user.id]);
  const available = candidates.filter((user) => !roles[user.id] && `${user.name} ${user.username}`.toLowerCase().includes(query.trim().toLowerCase()));
  const pages = Math.max(1, Math.ceil(available.length / 5));
  const currentPage = Math.min(page, pages - 1);
  const visibleUsers = available.slice(currentPage * 5, currentPage * 5 + 5);
  return <div>
    <label>Search users<input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} placeholder="Search name or username" /></label>
    <div className="area-user-results" aria-label="Available users">
      {available.length ? visibleUsers.map((user) => <div className="area-user-result" key={user.id}>
        <span>{user.name} <small>({user.username})</small></span>
        <button type="button" className="link" aria-label={`Add ${user.name} (${user.username})`} onClick={() => setRoles((current) => ({ ...current, [user.id]: "custodian" }))}>Add</button>
      </div>) : <p className="muted">{query ? "No available users match your search." : "No more users to add."}</p>}
    </div>
    {pages > 1 && <div className="area-user-pagination" aria-label="User list pages">
      <button type="button" className="secondary" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</button>
      <span>Page {currentPage + 1} of {pages} · {available.length} users</span>
      <button type="button" className="secondary" disabled={currentPage === pages - 1} onClick={() => setPage(currentPage + 1)}>Next</button>
    </div>}
    {available.length > 0 && <button type="button" className="link" onClick={() => setRoles((current) => ({ ...current, ...Object.fromEntries(available.map((user) => [user.id, "custodian"])) }))}>{query.trim() ? "Add all matching users" : "Add all users"}</button>}
    <p><strong>Selected users ({selected.length})</strong></p>
    {selected.length ? selected.map((u) => <div className="area-user-role" key={u.id}>
      <span>{u.name} <small>({u.username})</small></span>
      <label>Role for {u.name}<select value={roles[u.id]} onChange={(event) => setRoles((current) => ({ ...current, [u.id]: event.target.value }))}><option value="custodian">Custodian</option><option value="reviewer">Reviewer</option><option value="viewer">Viewer</option></select></label>
      <button type="button" className="link" aria-label={`Remove ${u.name} (${u.username})`} onClick={() => setRoles((current) => ({ ...current, [u.id]: "" }))}>Remove</button>
    </div>) : <p className="muted">No users selected.</p>}
  </div>;
}
function selectedAreaRoles(roles: AreaUserRoles) {
  return Object.entries(roles).filter(([, role]) => role).map(([user, role]) => ({ user: Number(user), role }));
}

function AreaForm({ cycle, editing, close, archive, saved }: {
  cycle: number;
  editing: Area | null;
  close: () => void;
  archive: () => void;
  saved: () => Promise<void>;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [candidates, setCandidates] = useState<AssignmentCandidate[]>([]);
  const [roles, setRoles] = useState<AreaUserRoles>({});
  const selectedUsers = selectedAreaRoles(roles);
  useEffect(() => {
    if (!editing) api<AssignmentCandidate[]>(`areas/?cycle=${cycle}&assignment_candidates=1`).then(setCandidates).catch((e) => setError(e.message));
  }, [cycle, editing]);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    const data = {
      ...(editing ? {} : { cycle }),
      ...(editing ? { code: form.get("code") } : {}),
      title: form.get("title"),
      icon: form.get("icon"),
      order: Number(form.get("order")),
      ...(!editing ? { user_roles: selectedUsers, assignment_reason: form.get("assignment_reason") || undefined } : {}),
    };
    try {
      await api(editing ? `areas/${editing.id}/` : "areas/", {
        method: editing ? "PATCH" : "POST",
        body: JSON.stringify(data),
      });
      await saved();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <Modal title={editing ? "Edit Accreditation Area" : "Add Accreditation Area"} close={close}>
    <form onSubmit={submit}>
      <ErrorBox error={error} />
      <div className="form-grid">
        <label>Area title<input name="title" required maxLength={180} defaultValue={editing?.title} /></label>
        {editing && <label>Area code<input name="code" required maxLength={20} defaultValue={editing.code} /></label>}
        <label>Icon<input name="icon" required maxLength={10} defaultValue={editing?.icon || "📁"} /></label>
        <label>Display order<input name="order" type="number" min="0" required defaultValue={editing?.order ?? 0} /></label>
      </div>
      {!editing && <fieldset>
        <legend>Assign users</legend>
        <p className="muted">Choose one, several, or all users. Custodians also need to be assigned to individual requirements before uploading evidence.</p>
        <AreaUserRoleSelector candidates={candidates} roles={roles} setRoles={setRoles} />
        {selectedUsers.length > 0 && <label>Assignment reason<textarea name="assignment_reason" required maxLength={1000} /></label>}
      </fieldset>}
      <div className="form-actions">{editing?.can_archive && <button className="secondary area-archive-button" type="button" onClick={archive}>Archive area</button>}<button className="secondary" type="button" onClick={close}>Cancel</button>
        <button className="primary" disabled={busy}>{busy ? "Saving…" : editing ? "Save changes" : "Add area"}</button></div>
    </form>
  </Modal>;
}

function RequirementForm({
  areas,
  editing,
  close,
  saved,
}: {
  areas: Area[];
  editing: Requirement | null;
  close: () => void;
  saved: () => Promise<void>;
}) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [applicable, setApplicable] = useState(editing?.applicable ?? true);
  const [items, setItems] = useState([{ label: "", criteria: "" }]);
  const [exclusionReason, setExclusionReason] = useState(editing?.exclusion_reason ?? "");
  const [selectedArea, setSelectedArea] = useState(editing?.area || areas[0]?.id || 0);
  const [person, setPerson] = useState<AssignmentCandidate | null>(editing?.responsible_user ? { id: editing.responsible_user, name: editing.responsible, username: "" } : null);
  const [personSearch, setPersonSearch] = useState("");
  const [personResults, setPersonResults] = useState<{ users: AssignmentCandidate[]; has_more: boolean }>({ users: [], has_more: false });
  const [personError, setPersonError] = useState("");
  useEffect(() => {
    if (!selectedArea) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api<{ users: AssignmentCandidate[]; has_more: boolean }>(`areas/${selectedArea}/responsible-users/?search=${encodeURIComponent(personSearch)}`)
        .then((result) => { if (!cancelled) { setPersonResults(result); setPersonError(""); } })
        .catch((failure) => { if (!cancelled) { setPersonResults({ users: [], has_more: false }); setPersonError(failure.message); } });
    }, 200);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [selectedArea, personSearch]);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editing && !person) { setError("Select a responsible user."); return; }
    setBusy(true);
    setError("");
    const f = new FormData(e.currentTarget);
    const data = {
      area: Number(f.get("area")),
      ...(editing ? { code: f.get("code") } : {}),
      title: f.get("title"),
      description: f.get("description"),
      ...(person && person.id !== editing?.responsible_user ? { responsible_user: person.id } : {}),
      deadline: f.get("deadline") || null,
      active: f.get("active") === "on",
      applicable,
      exclusion_reason: applicable ? "" : f.get("exclusion_reason"),
      applicability_reason: editing && (applicable !== editing.applicable || exclusionReason !== editing.exclusion_reason) ? f.get("applicability_reason") : "",
      change_reason: editing && f.get("description") !== editing.description ? f.get("change_reason") : "",
      ...(!editing
        ? { items: items.map((i) => ({ ...i, mandatory: true })) }
        : {}),
    };
    try {
      await api(editing ? `requirements/${editing.id}/` : "requirements/", {
        method: editing ? "PATCH" : "POST",
        body: JSON.stringify(data),
      });
      await saved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={editing ? "Edit Requirement" : "Add Requirement"}
      close={close}
    >
      <form onSubmit={submit}>
        <ErrorBox error={error} />
        <div className="form-grid">
          <label>
            Accreditation area
            <select
              name="area"
              value={selectedArea}
              onChange={(event) => { setSelectedArea(Number(event.target.value)); setPerson(null); }}
              disabled={!!editing}
            >
              {areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.title}
                </option>
              ))}
            </select>
            {editing && (
              <input type="hidden" name="area" value={editing.area} />
            )}
          </label>
          {editing && <label>
            Requirement code
            <input
              name="code"
              required
              maxLength={40}
              defaultValue={editing.code}
            />
          </label>}
        </div>
        <label>
          Requirement title
          <input
            name="title"
            required
            maxLength={180}
            defaultValue={editing?.title}
          />
        </label>
        <label>
          Description / acceptance criteria
          <textarea
            name="description"
            rows={3}
            defaultValue={editing?.description}
          />
        </label>
        <div className="form-grid">
          <div>
            <label>Responsible person
              <input type="search" value={personSearch} onChange={(event) => { setPersonSearch(event.target.value); setPerson(null); }} placeholder="Search name or username" />
            </label>
            {!person && <>
              <ErrorBox error={personError} />
              <div className="area-user-results responsible-user-results" aria-label="Responsible user search results">
                {personResults.users.length ? personResults.users.map((user) => <button type="button" className="responsible-user-option" key={user.id} onClick={() => setPerson(user)}>{user.name} ({user.username})</button>) : <p className="muted">No users found.</p>}
              </div>
              {personResults.has_more && <small>Refine your search to find more users.</small>}
            </>}
            {person ? <p>Selected: <strong>{person.name}{person.username ? ` (${person.username})` : ""}</strong> <button type="button" className="link" onClick={() => setPerson(null)}>Change</button></p> : editing?.responsible_user == null && editing ? <p className="muted">Current legacy value: {editing.responsible}.</p> : null}
            <small>To allow uploads, also assign the custodian to the requirement after saving.</small>
          </div>
          <label>
            Deadline
            <input
              type="date"
              name="deadline"
              defaultValue={editing?.deadline || ""}
            />
          </label>
        </div>
        <label className="check">
          <input
            type="checkbox"
            name="active"
            defaultChecked={editing?.active ?? true}
          />
          Active requirement
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={applicable}
            onChange={(e) => setApplicable(e.target.checked)}
          />
          Applicable to this cycle
        </label>
        {!applicable && (
          <label>
            Exclusion reason
            <textarea
              name="exclusion_reason"
              required
              value={exclusionReason}
              onChange={(event) => setExclusionReason(event.target.value)}
            />
          </label>
        )}
        {editing && (applicable !== editing.applicable || !applicable) && <label>Applicability decision reason<textarea name="applicability_reason" required={applicable !== editing.applicable || exclusionReason !== editing.exclusion_reason} /></label>}
        {editing && <label>Criteria change reason (required when description changes)<textarea name="change_reason" /></label>}
        {!editing && (
          <fieldset>
            <legend>Mandatory evidence checklist</legend>
            {items.map((item, i) => (
              <div className="checklist-edit" key={i}>
                <label>
                  Evidence item {i + 1}
                  <input
                    required
                    maxLength={180}
                    value={item.label}
                    onChange={(e) =>
                      setItems(
                        items.map((x, n) =>
                          n === i ? { ...x, label: e.target.value } : x,
                        ),
                      )
                    }
                    placeholder="e.g. Faculty development plan"
                  />
                </label>
                <label>
                  Acceptance criteria
                  <input
                    value={item.criteria}
                    onChange={(e) =>
                      setItems(
                        items.map((x, n) =>
                          n === i ? { ...x, criteria: e.target.value } : x,
                        ),
                      )
                    }
                    placeholder="What must this evidence demonstrate?"
                  />
                </label>
                {items.length > 1 && (
                  <button
                    className="link"
                    type="button"
                    onClick={() => setItems(items.filter((_, n) => n !== i))}
                  >
                    Remove item
                  </button>
                )}
              </div>
            ))}
            <button
              className="link"
              type="button"
              onClick={() => setItems([...items, { label: "", criteria: "" }])}
            >
              <Plus size={16} />
              Add evidence item
            </button>
          </fieldset>
        )}
        <div className="form-actions">
          <button className="secondary" type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? "Saving…" : "Save Requirement"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function AreaAccessForm({ area, close }: { area: Area; close: () => void }) {
  type Grant = { user: number; name: string; username: string; role: string };
  type Access = { assignments: Grant[]; candidates: AssignmentCandidate[] };
  const [data, setData] = useState<Access | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [roles, setRoles] = useState<AreaUserRoles>({});
  const load = () => api<Access>(`areas/${area.id}/access/`).then(setData);
  useEffect(() => { load().catch((e) => setError(e.message)); }, [area.id]);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setError(""); const form = new FormData(e.currentTarget);
    try { await post(`areas/${area.id}/access/`, { user: Number(form.get("user")), role: form.get("role"), action: form.get("action"), reason: form.get("reason") }); await load(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function addUsers(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setError(""); const form = new FormData(e.currentTarget);
    try { await post(`areas/${area.id}/access/`, { user_roles: selectedAreaRoles(roles), reason: form.get("reason") }); setRoles({}); await load(); }
    catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
  }
  return <Modal title={`Assign users: ${area.title}`} close={close}>
    <ErrorBox error={error} />
    <p>After adding a Custodian here, assign them to each requirement they will work on.</p>
    <p>Cycle-wide Viewer or Coordinator access is managed separately and is not removed here.</p>
    <p><strong>Current area assignments:</strong> {data?.assignments.length ? data.assignments.map((g) => `${g.name} (${g.username}) — ${g.role}`).join(", ") : "None"}</p>
    <form onSubmit={addUsers}>
      <AreaUserRoleSelector candidates={data?.candidates.filter((user) => user.is_active !== false) || []} roles={roles} setRoles={setRoles} />
      <label>Reason for adding access<textarea name="reason" required maxLength={1000} /></label>
      <button className="primary" disabled={!data || busy || !selectedAreaRoles(roles).length}>{busy ? "Saving…" : "Assign selected users"}</button>
    </form>
    <form onSubmit={submit}>
    <h3>Remove an assignment</h3>
    <label>User<select name="user" required disabled={!data}><option value="">Select user</option>{data?.candidates.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.username})</option>)}</select></label>
    <label>Role<select name="role"><option value="custodian">Custodian</option><option value="reviewer">Reviewer</option><option value="viewer">Viewer</option></select></label>
    <input type="hidden" name="action" value="remove" />
    <label>Reason<textarea name="reason" required maxLength={1000} /></label>
    <div className="form-actions"><button type="button" className="secondary" onClick={close}>Close</button><button className="secondary" disabled={!data || busy}>{busy ? "Saving…" : "Remove access"}</button></div>
  </form></Modal>;
}

function AreaComments({ area, canComment, close }: { area: Area; canComment: boolean; close: () => void }) {
  type Comment = { id: number; author: string; text: string; created_at: string };
  const [comments, setComments] = useState<Comment[]>([]), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const load = () => api<Comment[]>(`areas/${area.id}/comments/`).then(setComments);
  useEffect(() => { load().catch((e) => setError(e.message)); }, [area.id]);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); const form = e.currentTarget; setBusy(true); setError("");
    try { await post(`areas/${area.id}/comments/`, { text: new FormData(form).get("text") }); form.reset(); await load(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title={`Area comments: ${area.title}`} close={close}><ErrorBox error={error} />
    {comments.length ? comments.map((c) => <div key={c.id}><strong>{c.author}</strong> <small>{new Date(c.created_at).toLocaleString()}</small><p>{c.text}</p></div>) : <p>No comments yet.</p>}
    {canComment && <form onSubmit={submit}><label>Comment<textarea name="text" required maxLength={4000} /></label><button className="primary" disabled={busy}>{busy ? "Sending…" : "Post comment"}</button></form>}
  </Modal>;
}

function AssignmentForm({ requirement, close, saved }: { requirement: Requirement; close: () => void; saved: () => Promise<void> }) {
  const [data, setData] = useState<{ assignments: Requirement["assignments"]; candidates: AssignmentCandidate[] } | null>(null),
    [error, setError] = useState(""), [busy, setBusy] = useState(false), [replace, setReplace] = useState(false);
  useEffect(() => { api<{ assignments: Requirement["assignments"]; candidates: AssignmentCandidate[] }>(`requirements/${requirement.id}/assignments/`).then(setData).catch((e) => setError(e.message)); }, [requirement.id]);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setError(""); const f = new FormData(e.currentTarget);
    try { await post(`requirements/${requirement.id}/assignments/`, { user: Number(f.get("user")), reason: f.get("reason"), replace }); await saved(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title="Manage requirement assignments" close={close}><form onSubmit={submit}>
    <ErrorBox error={error} />
    <p className="muted">Assignments are limited to active Custodians with a grant in this exact area and cycle. A reason is recorded in the audit trail.</p>
    <p><strong>Current:</strong> {data?.assignments?.length ? data.assignments.map((a) => a.name).join(", ") : "No active assignees"}</p>
    <label>Assigned contributor<select name="user" required disabled={!data}><option value="">Select user</option>{data?.candidates.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}</select></label>
    <label className="check"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />Replace the current active assignees</label>
    <label>Assignment or reassignment reason<textarea name="reason" rows={3} required /></label>
    <div className="form-actions"><button className="secondary" type="button" onClick={close}>Cancel</button><button className="primary" disabled={busy || !data}>{busy ? "Saving…" : replace ? "Reassign" : "Add assignee"}</button></div>
  </form></Modal>;
}

function StewardshipForm({ document, close, saved }: { document: Document; close: () => void; saved: () => Promise<void> }) {
  const [data, setData] = useState<{ steward_id: number | null; candidates: AssignmentCandidate[] } | null>(null),
    [error, setError] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => { api<{ steward_id: number | null; candidates: AssignmentCandidate[] }>(`documents/${document.id}/stewardship/`).then(setData).catch((e) => setError(e.message)); }, [document.id]);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setError(""); const f = new FormData(e.currentTarget);
    try { await post(`documents/${document.id}/stewardship/`, { steward: Number(f.get("steward")), reason: f.get("reason") }); await saved(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title="Delegate document stewardship" close={close}><form onSubmit={submit}>
    <ErrorBox error={error} /><p className="muted">This explicit Coordinator action transfers future replacement and submission stewardship. It does not alter historic versions or submissions.</p>
    <label>New steward<select name="steward" required defaultValue={data?.steward_id || ""} disabled={!data}><option value="">Select user</option>{data?.candidates.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}</select></label>
    <label>Delegation reason<textarea name="reason" rows={3} required /></label>
    <div className="form-actions"><button className="secondary" type="button" onClick={close}>Cancel</button><button className="primary" disabled={busy || !data}>{busy ? "Saving…" : "Delegate stewardship"}</button></div>
  </form></Modal>;
}

function UploadForm({
  context,
  requirements,
  close,
  saved,
}: {
  context: { doc?: Document; item?: Item; requirement?: number; area?: number };
  requirements: Requirement[];
  close: () => void;
  saved: (message: string) => Promise<void>;
}) {
  const useDirectR2Uploads = import.meta.env.VITE_R2_DIRECT_UPLOADS === "true";
  const [error, setError] = useState(""),
    [requirementSearch, setRequirementSearch] = useState(""),
    [busy, setBusy] = useState(false),
    [uploaded, setUploaded] = useState<Document | null>(null),
    [uploadUncertain, setUploadUncertain] = useState(false),
    [uploadOperationKey, setUploadOperationKey] = useState(() => crypto.randomUUID());
  const pendingUpload = useRef<{ key: string; form: FormData } | null>(null);
  const fieldsLocked = busy || uploadUncertain || !!uploaded;
  async function uploadDirectToR2(form: FormData, key: string): Promise<Document> {
    const file = form.get("file");
    if (!(file instanceof File) || !file.name) throw new Error("Choose a file to upload.");
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    const checksum = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const body: Record<string, unknown> = {
      file_name: file.name,
      file_size: file.size,
      checksum,
      valid_until: String(form.get("valid_until") || "") || null,
      override_reason: String(form.get("override_reason") || ""),
    };
    if (context.doc) {
      body.document = context.doc.id;
    } else {
      body.title = String(form.get("title") || "");
      body.category = String(form.get("category") || "Supporting Document");
      body.area = Number(form.get("area") || context.area || 0);
      body.requirement = Number(form.get("requirement") || context.requirement || 0);
    }
    const prepared = await api<{
      completed: boolean;
      document?: Document;
      upload_id?: string;
      upload_url?: string;
      headers?: Record<string, string>;
    }>("uploads/prepare/", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Idempotency-Key": key },
    });
    if (prepared.completed && prepared.document) return prepared.document;
    if (!prepared.upload_id || !prepared.upload_url || !prepared.headers)
      throw new Error("The server returned an incomplete upload authorization.");
    let uploadedResponse: Response;
    try {
      uploadedResponse = await fetch(prepared.upload_url, {
        method: "PUT",
        headers: prepared.headers,
        body: file,
      });
    } catch {
      throw new Error("Unable to reach private file storage. Retry this same upload.");
    }
    if (!uploadedResponse.ok) {
      throw new ApiError(
        uploadedResponse.status === 403
          ? "The short-lived upload link expired. Retry this same upload to refresh it."
          : "Private file storage did not accept the upload.",
        uploadedResponse.status,
      );
    }
    return api<Document>(`uploads/${prepared.upload_id}/complete/`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  }
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!pendingUpload.current) {
      const form = new FormData(e.currentTarget);
      if (context.requirement) form.set("requirement", String(context.requirement));
      if (!context.doc) {
        const area = context.area ?? requirements.find((requirement) => requirement.id === Number(form.get("requirement")))?.area;
        if (!area) { setError("Select a requirement for this document."); return; }
        form.set("area", String(area));
      }
      if (!form.get("valid_until")) form.delete("valid_until");
      pendingUpload.current = { key: uploadOperationKey, form };
    }
    const { key, form: f } = pendingUpload.current;
    setBusy(true);
    setError("");
    let savedDocument = uploaded;
    try {
      const doc =
        uploaded ||
        (useDirectR2Uploads
          ? await uploadDirectToR2(f, key)
          : await api<Document>(
              context.doc ? `documents/${context.doc.id}/versions/` : "documents/",
              { method: "POST", body: f, headers: { "Idempotency-Key": key } },
            ));
      savedDocument = doc;
      if (!uploaded) {
        setUploaded(doc);
      }
      setUploadUncertain(false);
      if (context.item) {
        await post<{ id: number }>("evidence-mappings/", {
          item: context.item.id,
          document: doc.id,
          override_reason: f.get("override_reason"),
        });
      }
      await saved(
        context.item
          ? "Evidence uploaded and mapped. Submit it for review from the requirement."
          : "Draft version uploaded. Open a requirement to map it to an evidence item.",
      );
      pendingUpload.current = null;
    } catch (e) {
      if (savedDocument) {
        setError(context.item
          ? `The file is saved. Retry mapping: ${(e as Error).message}`
          : `The file was saved, but this screen could not finish. Check the repository before starting another upload. ${(e as Error).message}`);
      } else {
        const uncertain = !(e instanceof ApiError) || e.status < 300 || e.status >= 500;
        setUploadUncertain(uncertain);
        setError(uncertain
          ? `${(e as Error).message} We couldn't confirm whether the upload finished. Retry the same upload to avoid creating a duplicate.`
          : (e as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={
        context.doc ? `New Version: ${context.doc.title}` : "Upload Evidence"
      }
      close={close}
    >
      <form onSubmit={submit} onChange={() => {
        if (!fieldsLocked) {
          pendingUpload.current = null;
          setUploadOperationKey(crypto.randomUUID());
        }
      }}>
        <ErrorBox error={error} />
        <p className="muted" role="note">
          Uploaded files are not malware-scanned. Format validation and checksum checks do not detect malware.
        </p>
        {context.item && (
          <p className="muted">
            Map evidence for: <strong>{context.item.label}</strong>
          </p>
        )}
        {!context.doc && (
          <>
            {!context.item && <label>
              Find requirement
              <input
                type="search"
                value={requirementSearch}
                onChange={(event) => setRequirementSearch(event.target.value)}
                placeholder="Search code, title, or area"
                disabled={fieldsLocked}
              />
            </label>}
            {!context.item && <label>
              Requirement
                <select name="requirement" required disabled={fieldsLocked}>
                <option value="">Select your assigned requirement</option>
                {requirements.filter((requirement) => `${requirement.code} ${requirement.title} ${requirement.area_title}`.toLowerCase().includes(requirementSearch.trim().toLowerCase())).map((requirement) => <option key={requirement.id} value={requirement.id}>{requirement.code} — {requirement.title}</option>)}
              </select>
            </label>}
            <label>
              Document title
              <input
                name="title"
                required
                maxLength={180}
                disabled={fieldsLocked}
              />
            </label>
            <label>
              Document type
              <select name="category" disabled={fieldsLocked}>
                {[
                  "Supporting Document",
                  "Policy / Plan",
                  "Report",
                  "Inventory",
                  "Minutes",
                  "Certificate",
                ].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
          </>
        )}
        <label className="upload-zone">
          <Upload size={28} />
          <strong>Choose a document</strong>
          <span>PDF, DOCX, XLSX, PNG or JPEG · Up to 25 MB</span>
          <input
            name="file"
            type="file"
            accept=".pdf,.docx,.xlsx,.png,.jpg,.jpeg"
            required={!uploaded}
            disabled={fieldsLocked}
          />
        </label>
        <label>
          Valid until (optional)
          <input name="valid_until" type="date" disabled={fieldsLocked} />
        </label>
        <label>
          Coordinator override reason (required only outside assignment or stewardship)
          <textarea name="override_reason" rows={2} disabled={fieldsLocked} />
        </label>
        <p className="muted">
          Every upload creates an immutable version. Approvals never carry over
          automatically.
        </p>
        <div className="form-actions">
          <button className="secondary" type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy
              ? "Saving…"
              : uploadUncertain
                ? "Retry same upload"
                : uploaded
                ? "Retry mapping"
                : context.item
                  ? "Upload & Map"
                  : "Upload Draft"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function MappingForm({
  item,
  documents,
  preferredDocument,
  close,
  saved,
}: {
  item: Item;
  documents: Document[];
  preferredDocument?: string;
  close: () => void;
  saved: () => Promise<void>;
}) {
  const eligible = documents.filter((d) => d.can_upload && d.versions.length > 0),
    [docId, setDocId] = useState(eligible.find((document) => document.id === preferredDocument)?.id || eligible[0]?.id || ""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const f = new FormData(e.currentTarget);
    try {
      await post<{ id: number }>("evidence-mappings/", {
        item: item.id,
        document: docId,
        override_reason: f.get("override_reason"),
      });
      await saved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Use Existing Document" close={close}>
      <form onSubmit={submit}>
        <ErrorBox error={error} />
        <p>
          Link an existing document to <strong>{item.label}</strong>.
        </p>
        <label>
          Document
          <select
            value={docId}
            onChange={(e) => setDocId(e.target.value)}
            required
          >
            {eligible.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          Coordinator override reason (required only outside assignment or stewardship)
          <textarea name="override_reason" rows={2} />
        </label>
        {!eligible.length && (
          <p className="muted">No eligible documents in this area.</p>
        )}
        <div className="form-actions">
          <button className="secondary" type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !docId}>
            {busy ? "Mapping…" : "Map Document"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function PackageEditor({ requirement, draft, close, saved }: {
  requirement: Requirement; draft?: PackageAttempt; close: () => void; saved: () => Promise<void>;
}) {
  const choices = requirement.package_choices || [];
  const mappingIds = [...new Set(choices.map((choice) => choice.mapping))];
  const [selected, setSelected] = useState<Array<{ mapping: number; version: number; note: string }>>(
    draft?.items.map((item) => ({ mapping: item.mapping, version: item.version, note: item.note })) || [],
  );
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  function setEntry(mapping: number, entry: { mapping: number; version: number; note: string } | null) {
    setSelected((current) => [...current.filter((item) => item.mapping !== mapping), ...(entry ? [entry] : [])]);
  }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError("");
    const form = new FormData(event.currentTarget);
    try {
      await api(draft ? `packages/${draft.id}/` : "packages/", { method: draft ? "PATCH" : "POST",
        body: JSON.stringify({ requirement: requirement.id, notes: form.get("notes"), items: selected,
          override_reason: form.get("override_reason") }) });
      await saved();
    } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
  }
  async function removeDraft() {
    if (!draft || !window.confirm("Delete this unsubmitted draft?")) return;
    setBusy(true); setError("");
    try { await api(`packages/${draft.id}/`, { method: "DELETE" }); await saved(); }
    catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
  }
  return <Modal title={draft ? `Edit package attempt ${draft.number}` : "New package draft"} close={close}>
    <form onSubmit={submit}><ErrorBox error={error} />
      <div className="review-context"><h3>{requirement.title}</h3><p>{requirement.description || "Review the evidence checklist below."}</p>
        {requirement.items?.map((item) => <p key={item.id}>{item.label}{item.mandatory ? " (mandatory)" : ""}: {item.criteria || "No item criteria"}</p>)}
      </div>
      <label>Package notes<textarea name="notes" rows={3} defaultValue={draft?.notes || ""} /></label>
      <h3>Pinned evidence items</h3>
      {!mappingIds.length && <p className="muted">Map a document to an evidence item first. You can save an empty draft.</p>}
      {mappingIds.map((mapping) => {
        const versions: PackageChoice[] = choices.filter((choice) => choice.mapping === mapping);
        const current = selected.find((entry) => entry.mapping === mapping);
        return <div className="checklist-edit" key={mapping}>
          <label className="check"><input type="checkbox" checked={!!current} onChange={(event) => setEntry(mapping, event.target.checked ? { mapping, version: versions[0].version, note: "" } : null)} />Include {versions[0].item_label} · {versions[0].document_title}</label>
          {current && <><label>Exact version for {versions[0].item_label}<select value={current.version} onChange={(event) => setEntry(mapping, { ...current, version: Number(event.target.value) })}>
            {versions.map((choice) => <option key={choice.version} value={choice.version}>v{choice.version_number} · {choice.original_name} · SHA-256 {choice.checksum}</option>)}
          </select></label><label>Evidence note<textarea value={current.note} onChange={(event) => setEntry(mapping, { ...current, note: event.target.value })} /></label></>}
        </div>;
      })}
      <label>Coordinator override reason (required outside assignment or stewardship)<textarea name="override_reason" rows={2} /></label>
      <div className="form-actions">{draft && <button type="button" className="secondary" onClick={() => void removeDraft()} disabled={busy}>Delete draft</button>}
        <button type="button" className="secondary" onClick={close}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save draft"}</button></div>
    </form>
  </Modal>;
}


function PackageReviewForm({ attempt, close, saved }: { attempt: PackageAttempt; close: () => void; saved: () => Promise<void> }) {
  const [freshAttempt, setFreshAttempt] = useState<PackageAttempt | null>(null);
  const [requirement, setRequirement] = useState<Requirement | null>(null);
  const [outcome, setOutcome] = useState<"" | "approved" | "revisions_requested">("");
  const [error, setError] = useState(""), [busy, setBusy] = useState(false), [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    Promise.all([
      api<PackageAttempt>(`packages/${attempt.id}/`),
      api<Requirement>(`requirements/${attempt.requirement}/`),
    ]).then(([current, detail]) => {
      if (!active) return;
      setFreshAttempt(current);
      setRequirement(detail);
      if (!current.can_review) setError(`This package is ${labels[current.status] || current.status} and can no longer be reviewed. Refresh the review queue.`);
    }).catch((failure) => {
      if (active) setError(`Review context is unavailable. Close this dialog and refresh the review queue. ${(failure as Error).message}`);
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [attempt.id, attempt.requirement]);
  const canRecord = !loading && !error && !!freshAttempt?.can_review && !!requirement && !!outcome;
  const sourceAttempt = freshAttempt?.source_attempt
    ? requirement?.packages?.find((entry) => entry.id === freshAttempt.source_attempt)
    : undefined;
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canRecord || !freshAttempt) return;
    setBusy(true); setError("");
    const form = new FormData(event.currentTarget);
    try { await post(`packages/${freshAttempt.id}/review/`, { outcome, comment: form.get("comment") }); await saved(); }
    catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
  }
  return <Modal title={`Review package attempt ${freshAttempt?.number ?? attempt.number}`} close={close}><form onSubmit={submit}>
    <ErrorBox error={error} />
    {loading && <p role="status">Loading current review context…</p>}
    {freshAttempt && <div className="review-context"><h3>{freshAttempt.requirement_title}</h3>
      <p>Package owner: {freshAttempt.owner} · Submitted: {freshAttempt.submitted_at ? dateTime(freshAttempt.submitted_at) : "Not recorded"} · Status: {labels[freshAttempt.status] || freshAttempt.status}</p>
      <p>{freshAttempt.notes || "No package notes"}</p>
      <h4>Submitted criteria snapshot · revision {freshAttempt.criteria_revision ?? "not recorded"}</h4>
      <p>{freshAttempt.criteria_snapshot?.description || "No general criteria"}</p>
      {freshAttempt.criteria_snapshot?.items.map((item) => <p key={item.id}>{item.label}{item.mandatory ? " (mandatory)" : ""}: {item.criteria || "No item criteria"}</p>)}
      {requirement && <><h4>Current criteria · revision {requirement.criteria_revision}</h4><p>{requirement.description || "No general criteria"}</p>
        {requirement.items?.map((item) => <p key={item.id}>{item.label}{item.mandatory ? " (mandatory)" : ""}: {item.criteria || "No item criteria"}</p>)}</>}
      <h4>Pinned evidence</h4>
      {freshAttempt.items.map((item) => <div key={item.mapping}><p>{item.item_label} · {item.document_title} · {item.original_name} · version {item.version_number} · SHA-256 {item.checksum} · valid until {item.valid_until || "No expiry"} · {item.note || "No item note"} <a href={apiUrl(`document-versions/${item.version}/download/`)}>Download exact version</a></p>
        {item.content_type && canPreview({ content_type: item.content_type }) && <div className="requirement-file-preview"><h5>Evidence preview · {item.original_name}</h5><EvidencePreview version={{ id: item.version, original_name: item.original_name, content_type: item.content_type }} /></div>}
      </div>)}
      {freshAttempt.source_attempt && <p>Prior attempt {freshAttempt.source_attempt_number}: {sourceAttempt?.decision
        ? `${labels[sourceAttempt.decision.outcome] || sourceAttempt.decision.outcome} by ${sourceAttempt.decision.reviewer} · ${sourceAttempt.decision.comment || "No comment"}`
        : sourceAttempt ? `No review decision · status ${labels[sourceAttempt.status] || sourceAttempt.status}` : "Prior attempt decision is not visible to your role."}</p>}
    </div>}
    <label>Decision<select required value={outcome} disabled={loading || !!error || !freshAttempt?.can_review} onChange={(event) => setOutcome(event.target.value as "" | "approved" | "revisions_requested")}><option value="">Choose a decision</option><option value="approved">Approve package</option><option value="revisions_requested">Request revisions</option></select></label>
    <label>Review comments {outcome === "revisions_requested" ? "(required)" : "(optional)"}<textarea name="comment" rows={4} required={outcome === "revisions_requested"} disabled={loading || !!error || !freshAttempt?.can_review} /></label>
    <p className="muted">This decision applies to the whole pinned package attempt. Reject is pending an Academic Owner rule.</p>
    <div className="form-actions"><button type="button" className="secondary" onClick={close}>Close</button><button className="primary" disabled={busy || !canRecord}>{busy ? "Recording…" : "Record package decision"}</button></div>
  </form></Modal>;
}


function ReviewForm({
  submission,
  close,
  saved,
}: {
  submission: Submission;
  close: () => void;
  saved: () => Promise<void>;
}) {
  const [requirement, setRequirement] = useState<Requirement | null>(null),
    [freshSubmission, setFreshSubmission] = useState<Submission | null>(null),
    [outcome, setOutcome] = useState<"" | "approved" | "revision_requested" | "rejected">(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    api<Requirement>(`requirements/${submission.requirement}/`).then((detail) => {
      if (!active) return;
      const mapping = detail.items?.flatMap((item) => item.mappings).find((entry) => entry.id === submission.mapping);
      const current = mapping?.submissions.find((entry) => entry.id === submission.id);
      setRequirement(detail);
      if (!current) {
        setError("This submission is no longer visible. Close this dialog and refresh the review queue.");
      } else {
        setFreshSubmission(current);
        if (!current.can_review) setError(`This submission is ${labels[current.status] || current.status} and can no longer be reviewed. Refresh the review queue.`);
      }
    }).catch((failure) => {
      if (active) setError(`Review context is unavailable. Close this dialog and refresh the review queue. ${(failure as Error).message}`);
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [submission.id, submission.mapping, submission.requirement]);
  const mapping = requirement?.items?.flatMap((item) => item.mappings).find((entry) => entry.id === submission.mapping);
  const previousDecision = mapping?.submissions
    .filter((entry) => entry.id < submission.id && entry.decision)
    .sort((a, b) => b.id - a.id)[0]?.decision;
  const canRecord = !loading && !error && !!freshSubmission?.can_review && !!requirement && !!outcome;
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canRecord || !freshSubmission) return;
    setBusy(true);
    setError("");
    const f = new FormData(e.currentTarget);
    try {
      await post("review-decisions/", {
        submission: freshSubmission.id,
        outcome,
        comment: f.get("comment"),
      });
      await saved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Review Evidence" close={close}>
      <form onSubmit={submit}>
        <ErrorBox error={error} />
        {loading && <p role="status">Loading current review context…</p>}
        <div className="review-context">
          <h3>{freshSubmission?.document_title || submission.document_title}</h3>
          <p>
            Version {freshSubmission?.version_number ?? submission.version_number} · {freshSubmission?.item_label || submission.item_label}
          </p>
          <small>{freshSubmission?.requirement_title || submission.requirement_title}</small>
          {freshSubmission && <>
            <p>File: {freshSubmission.original_name} · SHA-256 {freshSubmission.checksum} · valid until {freshSubmission.valid_until || "No expiry"}</p>
            <p>Uploaded by {freshSubmission.uploaded_by} · submitted by {freshSubmission.submitted_by} · {dateTime(freshSubmission.submitted_at)}</p>
            <p>Current criteria revision {requirement?.criteria_revision}. Submission criteria revision {freshSubmission.criteria_revision ?? "unknown historical revision"}.</p>
          </>}
          {requirement && <section aria-label="Current requirement criteria">
            <h3>Current requirement criteria · revision {requirement.criteria_revision}</h3>
            <p>{requirement.description || "No general criteria"}</p>
            {requirement.items?.map((item) => <p key={item.id}>{item.label}{item.mandatory ? " (mandatory)" : ""}: {item.criteria || "No item criteria"}</p>)}
            {freshSubmission?.criteria_revision == null && <p className="muted">This legacy submission has no recorded historical criteria revision. The criteria above are current criteria.</p>}
          </section>}
          {previousDecision && <p>Most recent prior decision for this mapping: {labels[previousDecision.outcome] || previousDecision.outcome} by {previousDecision.reviewer} · {previousDecision.comment || "No comment"} · {dateTime(previousDecision.created_at)}</p>}
          {freshSubmission && canPreview(freshSubmission) && <div className="requirement-file-preview"><h3>Evidence preview · {freshSubmission.original_name}</h3><EvidencePreview version={{ id: freshSubmission.version, original_name: freshSubmission.original_name, content_type: freshSubmission.content_type }} /></div>}
          <a
            className="link"
            href={apiUrl(`document-versions/${freshSubmission?.version ?? submission.version}/download/`)}
          >
            <Download size={16} />
            Download this version
          </a>
        </div>
        <label>
          Decision
          <select required value={outcome} disabled={loading || !!error || !freshSubmission?.can_review} onChange={(e) => setOutcome(e.target.value as "" | "approved" | "revision_requested" | "rejected")}>
            <option value="">Choose a decision</option>
            <option value="approved">Approve</option>
            <option value="revision_requested">Request revisions</option>
            <option value="rejected">Reject</option>
          </select>
        </label>
        <label>
          Review comments {outcome !== "approved" ? "(required)" : "(optional)"}
          <textarea
            name="comment"
            required={outcome !== "approved"}
            rows={4}
            disabled={loading || !!error || !freshSubmission?.can_review}
            placeholder="Explain your decision or specify the changes needed."
          />
        </label>
        <p className="muted">
          This decision applies only to version {submission.version_number} for
          this evidence item and will be preserved in the audit trail.
        </p>
        <div className="form-actions">
          <button type="button" className="secondary" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !canRecord}>
            {busy ? "Recording…" : "Record Decision"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function CertificationForm({
  requirement,
  outcome,
  close,
  saved,
}: {
  requirement: Requirement;
  outcome: "complete" | "reopened";
  close: () => void;
  saved: () => Promise<void>;
}) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [selected, setSelected] = useState<number[]>([]);
  const completing = outcome === "complete";
  const packageMode = !!requirement.packages?.length;
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const f = new FormData(e.currentTarget);
    try {
      await post(`requirements/${requirement.id}/certifications/`, {
        outcome,
        rationale: f.get("rationale"),
        ...(completing ? packageMode ? { packages: selected } : { submissions: selected } : {}),
      });
      await saved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={completing ? "Mark Requirement Complete" : "Reopen Requirement"}
      close={close}
    >
      <form onSubmit={submit}>
        <ErrorBox error={error} />
        <div className="review-context">
          <h3>{requirement.title}</h3>
          <p>
            {completing
              ? "This will count the requirement toward compliance."
              : "This will remove the requirement from completed compliance."}
          </p>
        </div>
        {completing && <div className="review-context">
          <h3>Applicable criteria · revision {requirement.criteria_revision}</h3>
          <p>{requirement.description || "No general criteria"}</p>
          {requirement.items?.map((item) => <p key={item.id}>{item.label}{item.mandatory ? " (mandatory)" : ""}: {item.criteria || "No item criteria"}</p>)}
          <h3>Select exact approved evidence</h3>
          {packageMode ? requirement.package_certification_candidates?.map((attempt) => <label className="check" key={attempt.id}>
            <input type="checkbox" checked={selected.includes(attempt.id)} onChange={(event) => setSelected(event.target.checked ? [...selected, attempt.id] : selected.filter((id) => id !== attempt.id))} />
            Approved package attempt {attempt.number} · {attempt.items.map((item) => `${item.item_label}: ${item.original_name} v${item.version_number} SHA-256 ${item.checksum}`).join(" · ")}
          </label>) : requirement.certification_candidates?.map((candidate) => <label className="check" key={candidate.submission}>
            <input type="checkbox" checked={selected.includes(candidate.submission)} onChange={(event) => setSelected(event.target.checked ? [...selected, candidate.submission] : selected.filter((id) => id !== candidate.submission))} />
            <span>{candidate.item_label} · {candidate.document_title} · {candidate.original_name} · version {candidate.version_number} (#{candidate.version}) · submission #{candidate.submission} · SHA-256 {candidate.checksum} · valid until {candidate.valid_until || "No expiry"} · submission criteria {candidate.submission_criteria_revision ?? "legacy unknown"} <a href={apiUrl(`document-versions/${candidate.version}/download/`)} onClick={(event) => event.stopPropagation()}>Download selected version</a></span>
          </label>)}
        </div>}
        <label>
          Rationale
          <textarea
            name="rationale"
            required
            minLength={1}
            rows={4}
            placeholder={
              completing
                ? "State why this requirement is ready to be completed."
                : "State why this requirement must be reopened."
            }
          />
        </label>
        <p className="muted">
          Your decision, rationale, and date will be retained in the
          certification and audit history.
        </p>
        <div className="form-actions">
          <button type="button" className="secondary" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy
              ? "Saving…"
              : completing
                ? "Mark Complete"
                : "Reopen Requirement"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function PasswordChangeModal({ close, changed }: { close: () => void; changed: (message: string) => Promise<void> }) {
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    if (form.get("new_password") !== form.get("confirm_password")) {
      setError("The new passwords do not match.");
      return;
    }
    setBusy(true); setError("");
    try {
      const result = await post<{ detail: string }>("auth/password-change/", {
        current_password: form.get("current_password"), new_password: form.get("new_password"),
      });
      close(); await changed(result.detail);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title="Change password" close={close}>
    <form onSubmit={submit}>
      <ErrorBox error={error} />
      <label>Current password<input name="current_password" type="password" autoComplete="current-password" required /></label>
      <label>New password<input name="new_password" type="password" autoComplete="new-password" minLength={12} required /></label>
      <label>Confirm new password<input name="confirm_password" type="password" autoComplete="new-password" minLength={12} required /></label>
      <p className="muted">Use at least 12 characters and avoid common or personal passwords.</p>
      <div className="form-actions"><button type="button" className="secondary" onClick={close}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Changing…" : "Change password"}</button></div>
    </form>
  </Modal>;
}

function PasswordRecovery({ close, uid, token }: { close: () => void; uid: string | null; token: string | null }) {
  const confirming = Boolean(uid && token);
  const [error, setError] = useState(""), [notice, setNotice] = useState(""), [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); const form = new FormData(e.currentTarget); setError("");
    if (confirming && form.get("new_password") !== form.get("confirm_password")) { setError("The new passwords do not match."); return; }
    setBusy(true);
    try {
      const result = await post<{ detail: string }>(confirming ? "auth/password-reset-confirm/" : "auth/password-reset/", confirming ? { uid, token, new_password: form.get("new_password") } : { email: form.get("email") });
      setNotice(result.detail);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title={confirming ? "Choose a new password" : "Password recovery"} close={close}>
    <form onSubmit={submit}><ErrorBox error={error} />{notice && <div className="notice" role="status">{notice}</div>}
      {confirming ? <><label>New password<input name="new_password" type="password" autoComplete="new-password" minLength={12} required /></label><label>Confirm new password<input name="confirm_password" type="password" autoComplete="new-password" minLength={12} required /></label></> : <><p className="muted">Enter your institutional email. If recovery email is not configured, contact an administrator.</p><label>Email address<input name="email" type="email" autoComplete="email" required /></label></>}
      <div className="form-actions"><button type="button" className="secondary" onClick={close}>Cancel</button><button className="primary" disabled={busy || Boolean(notice)}>{busy ? "Sending…" : confirming ? "Reset password" : "Send recovery link"}</button></div>
    </form>
  </Modal>;
}

function ArchiveTransitionModal({ target, close, submit }: { target: { kind: "cycle" | "area" | "requirement"; action: "archive" | "restore"; id: number; title: string }; close: () => void; submit: (action: "archive" | "restore", rationale: string) => Promise<void> }) {
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const archiving = target.action === "archive";
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setError("");
    try { await submit(target.action, String(new FormData(e.currentTarget).get("rationale") || "")); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const label = target.kind === "area" ? "accreditation area" : target.kind;
  const description = archiving
    ? target.kind === "area" ? "Remove this area and its requirements from current monitoring. Its evidence, decisions, and audit history remain available as read only records." : "Remove this record from current monitoring. Its evidence, decisions, and audit history remain available under the same access scope."
    : target.kind === "cycle" ? "Return this cycle to Closed. Reopening is a separate action." : target.kind === "area" ? "Return this area and its requirements to current monitoring." : "Return this requirement to current monitoring with its previous status and applicability.";
  return <Modal title={`${archiving ? "Archive" : "Restore"} ${label}`} close={close}>
    <form onSubmit={save}>
      <ErrorBox error={error} />
      <div className="review-context"><h3>{target.title}</h3><p>{description}</p></div>
      <label>Reason for {archiving ? "archiving" : "restoring"}<textarea name="rationale" rows={4} required maxLength={4000} /></label>
      <div className="form-actions"><button type="button" className="secondary" onClick={close}>Cancel</button><button className={archiving ? "danger" : "primary"} disabled={busy}>{busy ? "Saving…" : `${archiving ? "Archive" : "Restore"} ${label}`}</button></div>
    </form>
  </Modal>;
}

function CycleTransitionModal({ cycle, action, close, submit }: { cycle: Cycle; action: "close" | "reopen"; close: () => void; submit: (action: "close" | "reopen", rationale: string) => Promise<void> }) {
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const closing = action === "close";
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setError("");
    try { await submit(action, String(new FormData(e.currentTarget).get("rationale") || "")); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title={closing ? "Close accreditation cycle" : "Reopen accreditation cycle"} close={close}>
    <form onSubmit={save}>
      <ErrorBox error={error} />
      <div className="review-context"><h3>{cycle.title}</h3><p>{closing ? "Closing prevents requirement, evidence, submission, review, and certification changes. Downloads remain available." : "Reopening restores authorized work. This action is recorded in the audit trail."}</p></div>
      <label>Reason for {closing ? "closing" : "reopening"}<textarea name="rationale" rows={4} required placeholder={closing ? "State why this cycle is ready to close." : "State why work must resume in this cycle."} /></label>
      <div className="form-actions"><button type="button" className="secondary" onClick={close}>Cancel</button><button className={closing ? "danger" : "primary"} disabled={busy}>{busy ? "Saving…" : closing ? "Close cycle" : "Reopen cycle"}</button></div>
    </form>
  </Modal>;
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
