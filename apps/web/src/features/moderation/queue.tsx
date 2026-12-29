import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, FileText, Image, Inbox, MessageSquare, Search, X } from "lucide-react";
import { useState } from "react";
import { KeyboardGuide } from "@/ui/keyboard-guide";
import { actions, formatDate, rationales, reasonNames, targetNames } from "./labels";
import type { Decision, Decisions, Reason, Report, ReportFilter, Reports, ReviewSource, Target } from "@digital-content/core/moderation";
import styles from "./moderation.module.css";

export function Filters({ filter, update }: {
  filter: ReportFilter;
  update: (filter: ReportFilter) => void;
}) {
  return (
    <div className={styles.filters}>
      <div className={styles.filter}>
        <select aria-label="Report type" value={filter.target ?? ""} onChange={e => {
          const { reason } = filter;
          const target = e.currentTarget.value as Target | "";
          update({ ...(reason && { reason }), ...(target && { target }) });
        }}>
          <option value="">All types</option>
          {Object.entries(targetNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <ChevronDown size={16} aria-hidden />
      </div>
      <div className={styles.filter}>
        <select aria-label="Report reason" value={filter.reason ?? ""} onChange={e => {
          const { target } = filter;
          const reason = e.currentTarget.value as Reason | "";
          update({ ...(target && { target }), ...(reason && { reason }) });
        }}>
          <option value="">All reasons</option>
          {Object.entries(reasonNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <ChevronDown size={16} aria-hidden />
      </div>
    </div>
  );
}

const icons = { post: Image, preview: FileText, comment: MessageSquare };
type Inspect = (source: ReviewSource) => void;

export function CaseFinder({ caseId, find }: { caseId?: string; find: (id?: string) => void }) {
  const [value, setValue] = useState(caseId ?? "");
  const [invalid, setInvalid] = useState(false);
  return (
    <form className={styles.finder} role="search" aria-label="Decision history" autoComplete="off"
      onSubmit={event => {
        event.preventDefault();
        const id = value.trim().toLowerCase();
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) {
          setInvalid(true);
          return;
        }
        find(id);
      }}>
      <KeyboardGuide inline />
      <div className={styles.filters}>
        <input aria-label="Case ID" placeholder="Find by case ID" value={value} spellCheck={false}
          autoCapitalize="off" aria-invalid={invalid} maxLength={64} onChange={event => {
            setValue(event.currentTarget.value);
            setInvalid(false);
          }} />
        <button type="submit" aria-label="Find case" className={styles.icon} disabled={!value.trim()}>
          <Search size={18} aria-hidden />
        </button>
        {caseId && <button type="button" className={styles.icon} aria-label="Clear case search" onClick={() => find()}>
          <X size={18} aria-hidden />
        </button>}
      </div>
      {invalid && <p role="alert" className={styles.notice}>Enter a complete case ID from a decision notice.</p>}
    </form>
  );
}

function ReportRow({ report, active, open }: { report: Report; active: boolean; open: Inspect }) {
  const Icon = icons[report.target];
  const date = formatDate(report.reportedAt);
  const reason = reasonNames[report.reason];
  return (
    <li>
      <button type="button" className={styles.row} aria-current={active}
        aria-label={["Review " + report.target, reason, date].join(", ")}
        onClick={() => open({ reportToken: report.reportToken })}>
        <span className={styles.badge} data-type={report.target}><Icon size={19} aria-hidden /></span>
        <span className={styles.rowText}>
          <span className={styles.kicker}>{report.legacy ? "Legacy report" : targetNames[report.target]}</span>
          <strong>{reason}</strong>
          <time dateTime={report.reportedAt}>{date}</time>
        </span>
        <ChevronRight size={18} aria-hidden />
      </button>
    </li>
  );
}

function DecisionRow({ item, active, open }: { item: Decision; active: boolean; open: Inspect }) {
  const date = formatDate(item.decidedAt);
  const canReview = item.action === "hide-post" && !item.restoredByCaseId && !item.unavailable;
  const content = (
    <>
      <span className={styles.badge}><Check size={19} aria-hidden /></span>
      <span className={styles.rowText}>
        <span className={styles.kicker}>{targetNames[item.target]} · {rationales[item.rationale]}</span>
        <strong>{actions[item.action].past}{item.restoredByCaseId && " · Restored"}</strong>
        <time dateTime={item.decidedAt}>{date}</time>
        {canReview && <span className={styles.reviewLink}>Review hidden post</span>}
        {item.unavailable && <span className={styles.unavailable}>Restoration unavailable</span>}
      </span>
    </>
  );
  return (
    <li className={styles.decision}>
      {canReview ? (
        <button className={styles.row} type="button" aria-current={active}
          aria-label={"Review hidden post, " + date} onClick={() => open({ caseId: item.caseId })}>
          {content}<ChevronRight size={18} aria-hidden />
        </button>
      ) : <div className={styles.row}>{content}</div>}
      <details className={styles.record}>
        <summary>Case details</summary>
        <dl>
          <dt>Case ID</dt><dd>{item.caseId}</dd>
          <dt>Post ID</dt><dd>{item.postId}</dd>
          {item.commentId && <><dt>Comment ID</dt><dd>{item.commentId}</dd></>}
          <dt>Report</dt><dd>{reasonNames[item.reason]} · {formatDate(item.reportedAt)}</dd>
          {item.sourceCaseId && <><dt>Original decision</dt><dd>{item.sourceCaseId}</dd></>}
          {item.restoredByCaseId && <><dt>Restoration</dt><dd>{item.restoredByCaseId}</dd></>}
        </dl>
      </details>
    </li>
  );
}

export function Queue({ data, active, open, clearFilters, singleCase, page, previous, next }: {
  data: Reports | Decisions;
  active?: ReviewSource;
  open: Inspect;
  clearFilters?: () => void;
  singleCase: boolean;
  page: number;
  previous: () => void;
  next: () => void;
}) {
  const rows = "reports" in data
    ? data.reports.map(row => <ReportRow key={row.reportToken} report={row} open={open}
        active={!!active && "reportToken" in active && row.reportToken === active.reportToken} />)
    : data.decisions.map(row => <DecisionRow key={row.caseId} item={row} open={open}
        active={!!active && "caseId" in active && row.caseId === active.caseId} />);
  const paged = !!data.nextCursor || page > 1;
  return (
    <>
      {rows.length ? <ul className={styles.rows}>{rows}</ul> : (
        <div className={styles.empty}>
          <Inbox size={24} aria-hidden />
          <p role="status">{singleCase ? "No matching case is available to you."
            : paged ? "No matches on this page."
            : "decisions" in data ? "No decisions recorded here yet."
            : clearFilters ? "No reports match these filters." : "No open reports to review."}</p>
          {clearFilters && <button type="button" className={styles.secondary} onClick={clearFilters}>Clear filters</button>}
        </div>
      )}
      {paged && (
        <div className={styles.pagination}>
          <button type="button" aria-label="Previous page" onClick={previous} disabled={page === 1}>
            <ArrowLeft size={18} />
          </button>
          <span>Page {page}</span>
          <button type="button" aria-label="Next page" onClick={next} disabled={!data.nextCursor}>
            <ArrowRight size={18} />
          </button>
        </div>
      )}
    </>
  );
}
