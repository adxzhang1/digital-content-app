import { ArrowLeft, ArrowRight, Check, ChevronRight, FileText, Image, Inbox, MessageSquare } from "lucide-react";
import { actions, formatDate, rationales, reasonNames, targetNames } from "./labels";
import type { Decision, Decisions, Reason, Report, ReportFilter, Reports, ReviewSource, Target } from "./types";
import styles from "./moderation.module.css";

export function Filters({ filter, update }: {
  filter: ReportFilter;
  update: (filter: ReportFilter) => void;
}) {
  return (
    <div className={styles.filters}>
      <select aria-label="Report type" value={filter.target ?? ""} onChange={e => {
        const { reason } = filter;
        const target = e.currentTarget.value as Target | "";
        update({ ...(reason && { reason }), ...(target && { target }) });
      }}>
        <option value="">All types</option>
        {Object.entries(targetNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <select aria-label="Report reason" value={filter.reason ?? ""} onChange={e => {
        const { target } = filter;
        const reason = e.currentTarget.value as Reason | "";
        update({ ...(target && { target }), ...(reason && { reason }) });
      }}>
        <option value="">All reasons</option>
        {Object.entries(reasonNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </div>
  );
}

const icons = { post: Image, preview: FileText, comment: MessageSquare };
type Inspect = (source: ReviewSource) => void;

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
  const canReview = item.action === "hide-post" && !item.restoredByCaseId;
  const content = (
    <>
      <span className={styles.badge}><Check size={19} aria-hidden /></span>
      <span className={styles.rowText}>
        <span className={styles.kicker}>{targetNames[item.target]} · {rationales[item.rationale]}</span>
        <strong>{actions[item.action].past}{item.restoredByCaseId && " · Restored"}</strong>
        <time dateTime={item.decidedAt}>{date}</time>
        {canReview && <span className={styles.reviewLink}>Review hidden post</span>}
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

export function Queue({ data, active, open, filtered, page, previous, next }: {
  data: Reports | Decisions;
  active?: ReviewSource;
  open: Inspect;
  filtered: boolean;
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
        <div className={styles.empty} role="status">
          <Inbox size={24} aria-hidden />
          <p>{paged ? "No matches on this page."
            : "decisions" in data ? "No decisions recorded here yet."
            : filtered ? "No reports match these filters." : "No open reports to review."}</p>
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
