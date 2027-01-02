import { BaselinePicker, RunwayComparison } from "./RunwayComparison";
import { RunwayOpening } from "./RunwayOpening";
import { RunwayRequests } from "./runway-request";
import { useContext, useEffect, useEffectEvent, useState, useRef } from "react";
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
  budgetProblem,
  type Report,
  type RunwayDetail,
  type RunwayList,
  type Settings,
} from "@keel/domain/runway";
import { z } from "zod";
import { formatMoney, formatDate } from "./format";
import { RunwayInputs, Fold, type RunwayNavigation } from "./RunwayInputs";
import { RunwayAnalysis, RunwayResults } from "./RunwayResults";
import "./runway.css";

const preference = z.object({ id: z.uuid().nullable() });
const preview = z.object({ saved: z.literal(false), report: runwayReport });
export function Runway() {
  const { request } = useContext(RunwayRequests);
  const [opened, setOpened] = useState<{
    scenario: RunwayDetail;
    report: Report;
  }>();
  const [data, setData] = useState<RunwayList | null>(null),
    [error, fail] = useState(false),
    [retry, reload] = useState(0);
  useEffect(() => {
    let active = true;
    void request("", runwayList)
      .then(async (v) => {
        if (!active) return;
        if (v.preferred) {
          const savedId = v.preferred.id;
          const [scenario, replay] = await Promise.all([
            request("/" + savedId, runwayDetail),
            request("/preview", preview, { savedId }),
          ]);
          if (!active) return;
          setOpened({ scenario, report: replay.report });
        }
        if (active) setData(v);
      })
      .catch(() => {
        if (active) fail(true);
      });
    return () => {
      active = false;
    };
  }, [retry, request]);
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
  return <RunwayWorkspace initial={data} {...(opened ? { opened } : {})} />;
}
const savingLabel = "Saving…";
export function RunwayWorkspace({
  initial,
  opened,
  navigation,
  scenariosHref = "/scenarios",
}: {
  initial: RunwayList;
  opened?: { scenario: RunwayDetail; report: Report };
  navigation?: RunwayNavigation;
  scenariosHref?: string;
}) {
  const { request } = useContext(RunwayRequests);
  const [live, setLive] = useState(initial),
    [saved, open] = useState<RunwayDetail | null>(opened?.scenario ?? null);
  const [p, set] = useState(
    () =>
      opened?.scenario.snapshot.settings ??
      planDefaults(initial.source, dateAt(new Date().toISOString(), 1)),
  );
  const [result, show] = useState<Report | null>(opened?.report ?? null),
    [name, rename] = useState(opened?.scenario.name ?? ""),
    [message, status] = useState(""),
    [error, fail] = useState<{ message: string; saving: boolean } | null>(null),
    [busy, wait] = useState("");
  const [previous, pin] = useState<{
    name: string;
    r: Report;
    p: Settings;
  } | null>(null);
  const [mode, edit] = useState<"new" | "copy" | "update" | "rebase" | null>(
    null,
  );
  const [parentId, setParentId] = useState<string | null>(null);
  const [touched, touch] = useState(false);
  const [origin, back] = useState<string | null>(null);
  const [historical, selectBaseline] = useState<string | null>(null);
  const [preferred, prefer] = useState(initial.preferred ?? null);
  const [refresh, offer] = useState<RunwayList | null>(null),
    [epoch, reset] = useState(0);
  const id = useRef(crypto.randomUUID());
  const source = saved?.snapshot.source ?? live.source;
  const revision = saved?.snapshot.revision ?? live.revision;
  const budgetError = p.itemized ? budgetProblem(p.itemized) : null;
  const changed =
    !saved ||
    JSON.stringify(saved.snapshot.settings) !== JSON.stringify(p) ||
    saved.name !== name;
  const dirty = !!mode || changed;
  const discard = dirty && (touched || !!mode);
  const binding = {
    revision,
    ...(saved
      ? { savedId: saved.id }
      : historical
        ? { baselineId: historical }
        : {}),
  };
  const isDefault = !!saved && preferred?.id === saved.id;
  const previousId =
    mode === "update" ? saved?.id : mode === "rebase" ? parentId : null;
  function change(v: Partial<Settings>) {
    touch(true);
    set((current) => ({ ...current, ...v }));
    show(null);
    offer(null);
    status("");
    fail(null);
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
    fail(null);
    void fn()
      .catch((e: unknown) => {
        if (label !== savingLabel) window.scrollTo(0, 0);
        fail({
          message:
            e instanceof Error
              ? e.message
              : "Unable to finish. Your draft is unchanged.",
          saving: label === savingLabel,
        });
      })
      .finally(() => wait(""));
  }
  function check() {
    if (budgetError) throw new Error(budgetError);
    if (p.publicPool?.length === 0) checkPlan(source, p);
    if (p.months < 1)
      throw new Error("Enter at least one month under Spending.");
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
  const initialized = useRef(!!opened);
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
      edit(null);
      touch(false);
      back(null);
      selectBaseline(null);
      replace(v.snapshot.settings);
      rename(v.name);
      show(replay.report);

      window.scrollTo(0, 0);
    });
  }
  function save() {
    work(savingLabel, async () => {
      check();
      if (!name.trim()) throw new Error("Name the scenario before saving.");
      const v = await request("", runwayDetail, {
        ...binding,
        ...(previousId ? { previousId } : {}),
        id: id.current,
        name: name.trim(),
        settings: p,
      });
      const read = await request("/" + v.id, runwayDetail);
      open(read);
      edit(null);
      touch(false);
      back(null);
      selectBaseline(null);
      offer(null);
      rename(read.name);
      set(read.snapshot.settings);
      id.current = crypto.randomUUID();
      setLive({
        ...live,
        saved: [
          { id: read.id, name: read.name, createdAt: read.createdAt },
          ...live.saved.filter((x) => x.id !== read.id),
        ],
      });
      status("Scenario saved and reopened.");
      window.scrollTo(0, 0);
    });
  }
  function startNew() {
    work("Loading…", async () => {
      const now = await request("", runwayList);
      back(saved?.id ?? null);
      edit("new");
      open(null);
      selectBaseline(null);
      setLive(now);
      prefer(now.preferred ?? null);
      rename("");
      replace(planDefaults(now.source, dateAt(new Date().toISOString(), 1)));
    });
  }
  function setDefault() {
    if (!saved || dirty) return;
    work("Saving default…", async () => {
      const choice = await request("/default", preference, {
        id: isDefault ? null : saved.id,
        expected: preferred?.id ?? null,
      });
      prefer(
        choice.id
          ? { id: saved.id, name: saved.name, createdAt: saved.createdAt }
          : null,
      );
      status(choice.id ? "Default saved." : "Default cleared.");
    });
  }
  function compare(id: string) {
    if (!id) {
      offer(null);
      return;
    }
    work("Comparing…", async () => {
      const now = await request(
        "?baselineId=" + encodeURIComponent(id),
        runwayList,
      );
      offer(now);
    });
  }
  function rebase(q: Settings) {
    if (!refresh) return;
    back(saved?.id ?? origin);
    setParentId(
      mode === "rebase"
        ? parentId
        : mode === "copy"
          ? null
          : (saved?.id ?? null),
    );
    edit("rebase");
    selectBaseline(refresh.source.baseline);
    replace(q);
    setLive(refresh);
    open(null);
    rename(
      (name.trim() + " · " + (refresh.source.observed ?? "Rebased"))
        .replace(/^ · /, "")
        .slice(0, 100),
    );
    status("Rebased draft. Review access and debt.");
    window.scrollTo(0, 0);
  }
  const actions = (
    <ActionGroup wrap>
      {!result && (
        <Button
          tone="primary"
          onClick={calculate}
          disabled={!!busy || !!budgetError}
        >
          Preview runway
        </Button>
      )}
      <Button
        onClick={() => {
          change({
            ...examplePlan(source),
            publicPool: p.publicPool ?? null,
            holdToEnd: false,
            growthFrom: "start",
            itemized: null,
            refill: null,
            rules: p.rules,
            additions: p.additions,
            events: p.events,
            includedDebts: p.includedDebts,
            assumeNoDebt: p.assumeNoDebt,
          });
          reset(epoch + 1);
          status("Example loaded. Check dates.");
        }}
      >
        Use $120k example
      </Button>
    </ActionGroup>
  );
  const previewStatus = (
    <>
      {busy && <LoadingStatus>{busy}</LoadingStatus>}
      {error && <FormMessage tone="error">{error.message}</FormMessage>}
    </>
  );
  return (
    <Screen className="runway">
      <PageHeader
        title="Runway"
        eyebrow={<TextLink href={scenariosHref}>Scenarios</TextLink>}
        description={
          saved
            ? (mode === "copy" ? "Copy of " : dirty ? "Editing " : "") +
              saved.name +
              " · baseline " +
              (source.observed ?? "undated") +
              " · v" +
              (saved.snapshot.version ?? 1)
            : historical
              ? "Valuation " +
                (source.observed ?? "undated") +
                " · Start " +
                formatDate(p.start)
              : result
                ? formatDate(p.start) +
                  " · " +
                  p.months +
                  " months" +
                  (p.setup
                    ? " + " +
                      formatMoney(p.setup).replace(/\.00$/, "") +
                      " setup"
                    : "")
                : mode === "new"
                  ? "New scenario · baseline " + (source.observed ?? "undated")
                  : undefined
        }
        actions={
          <Badge>
            {dirty
              ? "Unsaved draft"
              : isDefault
                ? "Default scenario"
                : "Saved scenario"}
          </Badge>
        }
      />
      <div className="runway-stack">
        {!error?.saving && busy !== savingLabel && previewStatus}
        {message && <FormMessage role="status">{message}</FormMessage>}
        {result ? (
          <RunwayResults r={result} p={p} />
        ) : (
          !busy &&
          !error &&
          !message && (
            <p>
              {budgetError
                ? "Spending · " + budgetError
                : !source.baseline && !p.additions.length
                  ? "No baseline. Review Holdings or add a hypothetical asset."
                  : "Preview for results."}
            </p>
          )
        )}
      </div>
      <fieldset disabled={!!busy} className="runway-work">
        <div className="runway-stack">
          <ActionGroup wrap>
            {saved && !dirty && (
              <>
                <Button
                  tone="primary"
                  onClick={() => {
                    edit("update");
                    back(saved.id);
                    status("");
                  }}
                >
                  Edit scenario
                </Button>
                <Button
                  onClick={() => {
                    edit("copy");
                    back(saved.id);
                    rename(saved.name.slice(0, 95) + " copy");
                    fail(null);
                    status("");
                    id.current = crypto.randomUUID();
                  }}
                >
                  Duplicate
                </Button>
                <Button onClick={setDefault}>
                  {isDefault ? "Clear default" : "Set as default"}
                </Button>
              </>
            )}
            {!mode && (
              <Button onClick={startNew}>
                {discard ? "Discard & start new" : "New scenario"}
              </Button>
            )}
            {dirty && (origin || saved) && (
              <Button onClick={() => reopen(origin ?? saved!.id)}>
                Discard draft
              </Button>
            )}
          </ActionGroup>
          {preferred && !isDefault && (
            <p>
              Default · {preferred.name} ·{" "}
              {new Date(preferred.createdAt).toLocaleString()}
            </p>
          )}
          <Fold label={"Saved scenarios (" + live.saved.length + ")"}>
            {!live.saved.length ? (
              <p>No saved scenarios.</p>
            ) : (
              <RecordGroup>
                {live.saved.map((v) => (
                  <RecordRow
                    key={v.id}
                    title={v.name}
                    detail={
                      (v.id === preferred?.id ? "Default · " : "") +
                      new Date(v.createdAt).toLocaleString()
                    }
                    action={
                      <Button onClick={() => reopen(v.id)}>
                        {discard ? "Discard & open" : "Open"}
                      </Button>
                    }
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

          {initial.baselines?.length || live.baselines?.length ? (
            <Fold label="Compare baselines">
              <BaselinePicker
                key={revision}
                initial={live}
                value={refresh?.source.baseline ?? ""}
                select={compare}
                load={(id, done) =>
                  work("Loading…", async () =>
                    done(
                      await request(
                        "?beforeBaseline=" + encodeURIComponent(id),
                        runwayList,
                      ),
                    ),
                  )
                }
              />
              {refresh && !result && <p>Preview to compare.</p>}
              {refresh && result && (
                <RunwayComparison
                  key={"comparison-" + refresh.revision}
                  source={source}
                  other={refresh}
                  p={p}
                  result={result}
                  rebase={rebase}
                />
              )}
            </Fold>
          ) : null}
        </div>
      </fieldset>
      <fieldset disabled={!!busy} className="runway-work">
        <RunwayInputs
          navigation={navigation}
          result={result}
          busy={!!busy}
          key={epoch}
          p={p}
          source={source}
          change={change}
        />
        {result && (
          <RunwayAnalysis
            r={result}
            p={p}
            previous={previous}
            pin={() => pin({ r: result, p, name: name || "Pinned draft" })}
          />
        )}
        <div className="runway-stack">
          {actions}
          <Fold
            label={
              (saved
                ? "Pinned baseline"
                : historical
                  ? "Historical baseline"
                  : "Current baseline") +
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
            {result && <RunwayOpening result={result} p={p} source={source} />}
            {source.recorded && (
              <p>Recorded {new Date(source.recorded).toLocaleString()}</p>
            )}
            <ActionGroup>
              <Button
                onClick={() =>
                  work("Checking baseline…", async () => {
                    const now = await request("", runwayList);
                    if (now.revision === revision) {
                      offer(null);
                      status("This baseline is current.");
                    } else {
                      offer(now);
                      status(
                        "New baseline available. Compare baselines above.",
                      );
                    }
                  })
                }
              >
                Check for newer baseline
              </Button>
            </ActionGroup>
          </Fold>
        </div>
        <Panel title={previousId ? "Update scenario" : "Save a new scenario"}>
          <div className="runway-stack">
            <Field label="Scenario name" variant="filled">
              {(control) => (
                <Input
                  {...control}
                  maxLength={100}
                  value={name}
                  onChange={(e) => {
                    touch(true);
                    rename(e.target.value);
                    if (error?.saving) fail(null);
                    id.current = crypto.randomUUID();
                  }}
                />
              )}
            </Field>
            <p className="plan-inputs__copy">
              {previousId
                ? preferred
                  ? "Original and default unchanged."
                  : "Original unchanged."
                : !result
                  ? "Preview before saving."
                  : live.saved.length
                    ? "Saves a separate copy."
                    : "Set a default after saving."}
            </p>
            <ActionGroup wrap>
              <Button
                tone="primary"
                disabled={
                  !result ||
                  !name.trim() ||
                  !dirty ||
                  (mode === "update" && !changed) ||
                  !!busy
                }
                onClick={save}
              >
                {error?.saving
                  ? "Retry save"
                  : previousId
                    ? "Save updated version"
                    : "Save scenario"}
              </Button>
            </ActionGroup>
            {(error?.saving || busy === savingLabel) && previewStatus}
          </div>
        </Panel>
      </fieldset>
    </Screen>
  );
}
