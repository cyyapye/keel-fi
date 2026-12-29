import { requestKeel } from "./api-request";
import { useEffect, useEffectEvent, useState, useRef } from "react";
import {
  ActionGroup,
  Badge,
  Button,
  Field,
  FormMessage,
  Input,
  LoadingStatus,
  PageHeader,
  Panel,
  RecordGroup,
  RecordRow,
  Screen,
  TextLink,
} from "@keel/ui";
import {
  dateAt,
  examplePlan,
  planDefaults,
  runwayDetail,
  runwayList,
  runwayReport,
  settings,
  checkPlan,
  type Report,
  type RunwayDetail,
  type RunwayList,
  type Settings,
} from "@keel/domain/runway";
import { z } from "zod";
import { formatMoney, formatDate } from "./format";
import { RunwayInputs, Fold } from "./RunwayInputs";
import { RunwayResults } from "./RunwayResults";
import "./runway.css";

const root = "/api/v1/runway";
async function request<T extends z.ZodType>(
  path: string,
  schema: T,
  body?: unknown,
) {
  const res = await requestKeel(
    root + path,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : { cache: "no-store" },
  ).catch((error: unknown) => {
    if (path === "/preview")
      throw new Error(
        "Preview failed. Check your connection and try again. Your draft is unchanged.",
      );
    throw error;
  });
  const raw: unknown = await res.json();
  if (!res.ok)
    throw new Error(z.object({ error: z.string() }).parse(raw).error);
  return schema.parse(raw);
}
const preview = z.object({ saved: z.literal(false), report: runwayReport });
export function Runway() {
  const [data, setData] = useState<RunwayList | null>(null),
    [error, fail] = useState(false),
    [retry, reload] = useState(0);
  useEffect(() => {
    let active = true;
    void request("", runwayList)
      .then((v) => {
        if (active) setData(v);
      })
      .catch(() => {
        if (active) fail(true);
      });
    return () => {
      active = false;
    };
  }, [retry]);
  if (!data)
    return error ? (
      <Panel title="Runway could not load">
        <Button
          onClick={() => {
            fail(false);
            reload(retry + 1);
          }}
        >
          Retry
        </Button>
      </Panel>
    ) : (
      <LoadingStatus>Loading runway…</LoadingStatus>
    );
  return <Workspace initial={data} />;
}
function Workspace({ initial }: { initial: RunwayList }) {
  const [live, setLive] = useState(initial),
    [saved, open] = useState<RunwayDetail | null>(null);
  const [p, set] = useState(() =>
    planDefaults(initial.source, dateAt(new Date().toISOString(), 1)),
  );
  const [result, show] = useState<Report | null>(null),
    [name, rename] = useState(""),
    [message, status] = useState(""),
    [error, fail] = useState(""),
    [busy, wait] = useState("");
  const [previous, pin] = useState<{
    name: string;
    r: Report;
    p: Settings;
  } | null>(null);
  const [refresh, offer] = useState<RunwayList | null>(null),
    [epoch, reset] = useState(0);
  const id = useRef(crypto.randomUUID());
  const source = saved?.snapshot.source ?? live.source;
  const revision = saved?.snapshot.revision ?? live.revision;
  const dirty =
    !saved ||
    JSON.stringify(saved.snapshot.settings) !== JSON.stringify(p) ||
    saved.name !== name;
  const binding = { revision, ...(saved ? { savedId: saved.id } : {}) };
  function change(v: Partial<Settings>) {
    set({ ...p, ...v });
    show(null);
    status("");
    fail("");
    id.current = crypto.randomUUID();
  }
  function replace(q: Settings) {
    set(q);
    reset((n) => n + 1);
    id.current = crypto.randomUUID();
    show(null);
    offer(null);
  }
  function work(label: string, fn: () => Promise<void>) {
    if (busy) return;
    wait(label);
    status("");
    fail("");
    void fn()
      .catch((e: unknown) =>
        fail(
          e instanceof Error
            ? e.message
            : "Unable to finish. Your draft is unchanged.",
        ),
      )
      .finally(() => wait(""));
  }
  function check() {
    const parsed = settings.safeParse(p);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      throw new Error("Check " + issue.path.join(" · ") + ". " + issue.message);
    }
    checkPlan(source, p);
  }
  function calculate() {
    work("Calculating…", async () => {
      check();
      const v = await request("/preview", preview, { ...binding, changes: p });
      show(v.report);

      window.scrollTo(0, 0);
    });
  }
  const onInitialize = useEffectEvent(calculate);
  const initialized = useRef(false);
  useEffect(() => {
    if (initialized.current || !initial.source.baseline) return;
    initialized.current = true;
    onInitialize();
  }, [initial.source.baseline]);
  function reopen(key: string) {
    work("Opening…", async () => {
      const v = await request("/" + key, runwayDetail);
      const replay = await request("/preview", preview, { savedId: key });
      open(v);
      replace(v.snapshot.settings);
      rename(v.name);
      show(replay.report);

      window.scrollTo(0, 0);
    });
  }
  function save() {
    work("Saving…", async () => {
      check();
      if (!name.trim()) throw new Error("Name the scenario before saving.");
      const v = await request("", runwayDetail, {
        ...binding,
        id: id.current,
        name: name.trim(),
        settings: p,
      });
      const read = await request("/" + v.id, runwayDetail);
      open(read);
      rename(read.name);
      set(read.snapshot.settings);
      id.current = crypto.randomUUID();
      setLive({
        ...live,
        saved: [read, ...live.saved.filter((x) => x.id !== read.id)],
      });
      status("Scenario saved and reopened. Your active plan is unchanged.");
      window.scrollTo(0, 0);
    });
  }
  const actions = (
    <ActionGroup wrap>
      <Button tone="primary" onClick={calculate} disabled={!!busy}>
        Preview runway
      </Button>
      <Button
        onClick={() => {
          change({
            ...examplePlan(source),
            rules: p.rules,
            additions: p.additions,
            events: p.events,
            includedDebts: p.includedDebts,
            assumeNoDebt: p.assumeNoDebt,
          });
          reset(epoch + 1);
          status("Example loaded. Check payment and exit dates.");
        }}
      >
        Use $125k example
      </Button>
      {saved && (
        <Button
          onClick={() => {
            rename(saved.name.slice(0, 95) + " copy");
            id.current = crypto.randomUUID();
            status("Copy ready. Save under a new name.");
          }}
        >
          Duplicate
        </Button>
      )}
    </ActionGroup>
  );
  const previewStatus = (
    <>
      {busy && <LoadingStatus>{busy}</LoadingStatus>}
      {error && <FormMessage tone="error">{error}</FormMessage>}
    </>
  );
  return (
    <Screen className="runway">
      <PageHeader
        title="Runway"
        eyebrow={<TextLink href="/scenarios">Scenarios</TextLink>}
        description={
          saved
            ? (dirty ? "Editing a copy of " : "") +
              saved.name +
              " · baseline " +
              (source.observed ?? "unavailable")
            : result
              ? formatDate(p.start) +
                " · " +
                formatMoney(p.budget).replace(/\.00$/, "") +
                " in year one" +
                (p.setup
                  ? " + " + formatMoney(p.setup).replace(/\.00$/, "") + " setup"
                  : "")
              : undefined
        }
        actions={<Badge>{dirty ? "Unsaved draft" : "Saved scenario"}</Badge>}
      />
      <div className="runway-stack">
        {previewStatus}
        {message && <FormMessage role="status">{message}</FormMessage>}
        {result ? (
          <RunwayResults
            r={result}
            p={p}
            previous={previous}
            pin={() => pin({ r: result, p, name: name || "Pinned draft" })}
          />
        ) : (
          !busy &&
          !error &&
          !message && (
            <p>
              {!source.baseline && !p.additions.length
                ? "No accepted baseline yet. Add a hypothetical asset below or review your holdings."
                : "Preview to update results."}
            </p>
          )
        )}
      </div>
      <fieldset disabled={!!busy} className="runway-work">
        <div className="runway-stack">
          {actions}
          <Fold label={"Saved scenarios (" + live.saved.length + ")"}>
            {!live.saved.length ? (
              <p>Save a named preview to reopen it here.</p>
            ) : (
              <RecordGroup>
                {live.saved.map((v) => (
                  <RecordRow
                    key={v.id}
                    title={v.name}
                    detail={new Date(v.createdAt).toLocaleString()}
                    action={<Button onClick={() => reopen(v.id)}>Open</Button>}
                  />
                ))}
              </RecordGroup>
            )}
            {live.next && (
              <Button
                onClick={() =>
                  work("Loading…", async () => {
                    const page = await request(
                      "?after=" + encodeURIComponent(live.next!),
                      runwayList,
                    );
                    setLive({
                      ...live,
                      saved: [...live.saved, ...page.saved],
                      next: page.next,
                    });
                  })
                }
              >
                Load older scenarios
              </Button>
            )}
          </Fold>
          <Fold
            label={
              (saved ? "Pinned baseline" : "Current baseline") +
              " · " +
              (source.observed ?? "not available")
            }
          >
            <p>
              {source.assets.length} assets · {source.debts.length} obligations
              ·{" "}
              {source.annual === null
                ? "No plan budget"
                : formatMoney(source.annual) + " annualized plan spending"}
              .
            </p>
            {source.baseline ? (
              <p>
                Revision {source.baseline} · recorded {source.recorded}
              </p>
            ) : (
              <p>
                No accepted baseline. Add hypothetical balances or review
                Holdings first.
              </p>
            )}
            <ActionGroup>
              <Button
                onClick={() =>
                  work("Checking baseline…", async () => {
                    const now = await request("", runwayList);
                    if (now.revision === revision) {
                      offer(null);
                      status("This baseline is current.");
                    } else offer(now);
                  })
                }
              >
                Check for newer baseline
              </Button>
            </ActionGroup>
            {refresh && (
              <>
                <p>
                  {refresh.source.observed ?? "Unknown date"} ·{" "}
                  {source.assets.length} → {refresh.source.assets.length} assets
                  · {source.debts.length} → {refresh.source.debts.length}{" "}
                  obligations. Annualized spending{" "}
                  {source.annual === null
                    ? "unknown"
                    : formatMoney(source.annual)}{" "}
                  →{" "}
                  {refresh.source.annual === null
                    ? "unknown"
                    : formatMoney(refresh.source.annual)}
                  . Keep draft spending and hypothetical assets. Review changed
                  access rules and debt treatments again.
                </p>
                <RecordGroup>
                  {[
                    ...new Set(
                      [...source.assets, ...refresh.source.assets].map(
                        (a) => a.id,
                      ),
                    ),
                  ].map((key) => {
                    const before = source.assets.find((a) => a.id === key),
                      after = refresh.source.assets.find((a) => a.id === key);
                    if (JSON.stringify(before) === JSON.stringify(after))
                      return null;
                    const label = (a: typeof before) =>
                      !a
                        ? "Absent"
                        : (a.excluded ??
                          (a.value === null
                            ? "Unknown"
                            : formatMoney(a.value)));
                    return (
                      <RecordRow
                        key={key}
                        title={(after ?? before)!.name}
                        detail={label(before) + " → " + label(after)}
                      />
                    );
                  })}
                </RecordGroup>
                <Button
                  onClick={() => {
                    const unchanged = new Set(
                      [
                        ...p.additions,
                        ...refresh.source.assets.filter(
                          (a) =>
                            source.assets.find((b) => b.id === a.id)
                              ?.revision === a.revision &&
                            JSON.stringify(a) ===
                              JSON.stringify(
                                source.assets.find((b) => b.id === a.id),
                              ),
                        ),
                      ].map((a) => a.id),
                    );
                    replace({
                      ...p,
                      rules: p.rules.filter((r) => unchanged.has(r.id)),
                      includedDebts: [],
                      assumeNoDebt: false,
                    });
                    setLive(refresh);
                    open(null);
                    status(
                      "New baseline loaded into a draft. Review eligibility and preview again.",
                    );
                  }}
                >
                  Refresh draft
                </Button>
              </>
            )}
          </Fold>
        </div>
        <RunwayInputs key={epoch} p={p} source={source} change={change} />
        <Panel title="Save a new scenario">
          <div className="runway-stack">
            <Field label="Scenario name">
              <Input
                maxLength={100}
                value={name}
                onChange={(e) => {
                  rename(e.target.value);
                  id.current = crypto.randomUUID();
                }}
              />
            </Field>
            <p className="plan-inputs__copy">
              Saves a copy. Your holdings, goals and plan stay unchanged.
            </p>
            <ActionGroup wrap>
              <Button tone="primary" onClick={calculate}>
                Preview changes
              </Button>
              <Button
                disabled={!result || !name.trim() || !dirty || !!busy}
                onClick={save}
              >
                Save scenario
              </Button>
            </ActionGroup>
            {previewStatus}
          </div>
        </Panel>
      </fieldset>
    </Screen>
  );
}
