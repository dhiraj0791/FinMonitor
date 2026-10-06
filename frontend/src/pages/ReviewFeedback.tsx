import { useState } from "react";
import { Button, Card, ErrorState, LoadingState, Select, Table } from "../components/ui";
import { useApi } from "../hooks/useApi";
import { api } from "../services/api";
import type { Feedback, FeedbackAnalytics, FeedbackStatus } from "../types";

const TYPE_LABEL = { accepted: "Accepted", overridden: "Overridden", manual: "Manual" } as const;
const pct = (x: number | null) => (x === null ? "—" : `${Math.round(x * 100)}%`);

function ReviewActions({ f, onDone }: { f: Feedback; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const decide = async (decision: "approved" | "rejected") => {
    setBusy(true);
    setError(null);
    try {
      await api.review.decide(f.id, decision, note);
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="flex min-w-64 flex-col gap-1">
      <input aria-label={`Review note for feedback ${f.id}`} placeholder="Review note (optional)" maxLength={500}
        value={note} onChange={(e) => setNote(e.target.value)}
        className="rounded border border-slate-300 px-2 py-1 text-xs" />
      <div className="flex gap-1">
        <Button className="px-2 py-1 text-xs" disabled={busy} onClick={() => decide("approved")}>Approve</Button>
        <Button variant="danger" className="px-2 py-1 text-xs" disabled={busy} onClick={() => decide("rejected")}>Reject</Button>
      </div>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </div>
  );
}

function Analytics({ a }: { a: FeedbackAnalytics }) {
  return (
    <div className="space-y-3 text-sm">
      <p>
        {a.total_feedback} feedback records · {a.with_suggestion} with a suggestion ({a.accepted} accepted,{" "}
        {a.overridden} overridden) · {a.manual} manual
      </p>
      <p>
        <strong>Override rate {pct(a.override_rate)}</strong>
        <span className="text-slate-500"> (a user-feedback statistic, not the model's error rate)</span>
      </p>
      <p className="text-slate-950">
        Average confidence: accepted {pct(a.average_confidence_accepted)}, overridden {pct(a.average_confidence_overridden)}
      </p>
      <table className="text-xs" aria-label="Confidence bins">
        <thead><tr className="text-left text-slate-500"><th className="pr-4">Model confidence</th><th className="pr-4">Accepted</th><th className="pr-4">Overridden</th><th>Override rate</th></tr></thead>
        <tbody>
          {a.confidence_bins.map((b) => (
            <tr key={b.bin}><td className="pr-4">{b.bin}</td><td className="pr-4">{b.accepted}</td><td className="pr-4">{b.overridden}</td><td>{pct(b.override_rate)}</td></tr>
          ))}
        </tbody>
      </table>
      {Object.keys(a.overrides_by_model_version).length > 0 && (
        <p className="text-xs text-slate-950">
          By model version: {Object.entries(a.overrides_by_model_version)
            .map(([v, s]) => `${v}: ${s.overridden}/${s.accepted + s.overridden} overridden`).join(" · ")}
        </p>
      )}
      <p className="text-xs text-slate-500">
        Calibration: {a.calibration.sufficient ? `Brier score ${a.calibration.brier_score}` : a.calibration.message}{" "}
        Confidence values are raw model probabilities, not calibrated probabilities.
      </p>
    </div>
  );
}

export function ReviewFeedback() {
  const [status, setStatus] = useState<FeedbackStatus>("pending");
  const { data, error, loading, reload } = useApi(
    () => Promise.all([api.review.queue(status), api.review.analytics()]), [status]);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Classification feedback review</h1>
      <p className="max-w-3xl text-sm text-slate-950">
        User feedback is untrusted until reviewed. Only approved records can be exported into a training dataset;
        rejected records are kept for audit. Nothing here retrains or changes a model.
      </p>
      {loading ? <LoadingState /> : error || !data ? <ErrorState message={error ?? "Failed to load"} onRetry={reload} /> : (
        <>
          <Card title="Feedback statistics"><Analytics a={data[1]} /></Card>
          <Card>
            <div className="mb-3 w-48">
              <Select label="Show" value={status} onChange={(e) => setStatus(e.target.value as FeedbackStatus)}
                options={[{ value: "pending", label: "Pending" }, { value: "approved", label: "Approved" }, { value: "rejected", label: "Rejected" }]} />
            </div>
            <Table
              rows={data[0]}
              empty={`No ${status} feedback.`}
              columns={[
                { header: "Description", render: (f) => <span className="font-medium">{f.description}</span> },
                { header: "Original prediction", render: (f) => f.predicted_category ?? "—" },
                { header: "Confidence", align: "right", render: (f) => pct(f.confidence) },
                { header: "User category", render: (f) => f.final_category },
                { header: "Type", render: (f) => TYPE_LABEL[f.feedback_type] },
                { header: "Model", render: (f) => f.model_version ?? "—" },
                { header: "Submitted", render: (f) => new Date(f.created_at).toLocaleDateString() },
                {
                  header: status === "pending" ? "Review" : "Status",
                  render: (f) => (f.status === "pending" ? <ReviewActions f={f} onDone={reload} /> : (
                    <span>{f.status}{f.review_notes ? ` — ${f.review_notes}` : ""}</span>
                  )),
                },
              ]}
            />
          </Card>
        </>
      )}
    </div>
  );
}
