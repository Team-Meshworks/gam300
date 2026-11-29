import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CatalogueAsset } from "../shared/asset-runtime/catalogue";
import { assets } from "virtual:asset-catalogue";
import { App } from "./App";
import { Dialog } from "../shared/ui/Dialog";
import { playUiSound } from "./audio/ui-sounds";
import { BaseModelChooser } from "./home/BaseModelChooser";
import { needsBaseModel } from "./home/base-model";
import { RequestApproval } from "./reviews/RequestApproval";
import { PublishDialog } from "./publications/PublishDialog";
import { allPages, createReviewClient } from "./reviews/review-client";
import { HOTSPOT_ASSET } from "../shared/asset-runtime/hotspot";
import { createDocumentStore } from "./document-store";
import { createAccountClient, type AccountRole } from "./accounts/account-client";
import { LoginRedirect } from "./accounts/LoginRedirect";
import { readServerAssets } from "./persistence/server-assets";
import { readServerProject, type OpenedServerProject } from "./persistence/server-project-read";
import {
  connectServerProjectSession,
  type ServerSaveStatus,
} from "./persistence/server-project-session";
import { loadRecoverySession, type RecoverySession } from "./persistence/recovery-session";
import {
  pickProjectDestination,
  projectFilename,
  wasPickerCancelled,
  writeProjectFile,
} from "./persistence/project-files";
import { serializeProject } from "../shared/project/project-serialization";
import { deserializeProject } from "../shared/project/project-deserialization";
import { MAX_PROJECT_BYTES } from "../shared/project/project-limits";
import { createWorkspaceClient, isId, projectReceipt } from "./home/workspace-api";
import { isRecord, readField } from "../shared/project/validation-helpers";
import { Icon } from "./ui/Icon";
import { PendingCreateRecovery } from "./home/PendingCreateRecovery";
import {
  finishConfirmedCreation,
  loadCreationHead,
  createOperationKey,
  sendCreateOperation,
  readCreateOperation,
} from "./home/create-operation";
import { parseProgressContext, reviewReturnUrl } from "./projects/progress-navigation";

const accounts = createAccountClient();
const reviews = createReviewClient();
const workspace = createWorkspaceClient();
type Candidate = {
  opened: OpenedServerProject;
  recovery: RecoverySession | null;
  storageRevision: number;
  controller: AbortController;
};
type Active = {
  session: ReturnType<typeof connectServerProjectSession>;
  accountId: string;
  orgId: string | null;
  role: AccountRole;
  controller: AbortController;
  title: string;
};
const saveErrors: Partial<Record<ServerSaveStatus, string>> = {
  failed: "Save failed. Your edits are still here. Retry or export a copy.",
  conflict:
    "Another revision was saved. Export your edits or load the saved version; nothing will be overwritten automatically.",
  invalid:
    "Save needs changes. Check your document and assets, then try again. Your edits are still here.",
  rejected:
    "Saving is unavailable for this account or project. Keep a recovery copy or export your edits before leaving.",
};

function ChoiceDialog({
  title,
  children,
  cancel,
  busy = false,
  className = "",
}: {
  title: string;
  children: ReactNode;
  cancel: () => void;
  busy?: boolean;
  className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    node?.querySelector<HTMLButtonElement>("[data-initial-focus]")?.focus();
    return () => node?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className={`project-confirmation ${className}`}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) {
          cancel();
        }
      }}
    >
      <button
        className="project-confirmation-close"
        type="button"
        aria-label="Close dialog"
        disabled={busy}
        onClick={cancel}
      >
        <Icon name="close" />
      </button>
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}

// SCRUM-126 can open /?projectId=<id>; this boundary owns only the editor's save/recovery session.
export function ServerProjectEditor({ projectId }: { projectId: string }) {
  const [signedOut, setSignedOut] = useState(false);
  const [catalogue, setCatalogue] = useState<{
    all: readonly CatalogueAsset[];
    available: readonly CatalogueAsset[];
    unavailable: boolean;
  } | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        setError("");
        const identity = await accounts.getSession();
        if (controller.signal.aborted) return;
        if (!identity) {
          setSignedOut(true);
          return;
        }
        if (identity.mustChangePassword) throw new Error("Sign in before opening this project.");
        let approved: readonly CatalogueAsset[];
        let retained: readonly CatalogueAsset[];
        let unavailable = false;
        try {
          [approved, retained] = await Promise.all([
            readServerAssets(identity.userId, controller.signal),
            readServerAssets(identity.userId, controller.signal, fetch, projectId),
          ]);
        } catch (cause) {
          // Only open without a catalogue when the saved document needs no assets
          const empty = await readServerProject(
            projectId,
            identity.userId,
            new Map(),
            controller.signal,
          );
          if (!empty.ok || controller.signal.aborted) throw cause;
          approved = [];
          retained = [];
          unavailable = true;
        }
        const current = await accounts.getSession();
        if (controller.signal.aborted) return;
        if (!current) {
          setSignedOut(true);
          return;
        }
        if (
          current.userId !== identity.userId ||
          current.orgId !== identity.orgId ||
          current.role !== identity.role ||
          current.mustChangePassword ||
          current.developmentAssetsAllowed !== identity.developmentAssetsAllowed
        )
          throw new Error("The account changed. Sign in again.");
        const developmentAssets = current.developmentAssetsAllowed === true ? assets : [];
        if (!controller.signal.aborted)
          setCatalogue({
            all: [
              ...new Map(
                [...developmentAssets, ...approved, ...retained].map((asset) => [asset.id, asset]),
              ).values(),
            ],
            available: [...developmentAssets, ...approved],
            unavailable,
          });
      } catch (cause) {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "Approved assets could not be loaded.");
      }
    })();
    return () => controller.abort();
  }, [attempt, projectId]);
  if (signedOut) return <LoginRedirect />;
  if (!catalogue)
    return (
      <main className="editor-opening">
        {!error ? (
          <span className="sr-only" role="status">
            Loading approved assets...
          </span>
        ) : (
          <ChoiceDialog
            title="Couldn’t open your project"
            className="creator-recovery-dialog creator-opening-dialog"
            cancel={() => location.assign("/home")}
          >
            <p role="alert">{error}</p>
            <div className="creator-recovery-actions">
              <div className="creator-recovery-versions">
                <button onClick={() => location.assign("/home")}>Back to projects</button>
                <button
                  className="creator-recovery-primary-action"
                  onClick={() => setAttempt((value) => value + 1)}
                >
                  Retry opening
                </button>
              </div>
            </div>
          </ChoiceDialog>
        )}
      </main>
    );
  return (
    <>
      {catalogue.unavailable && (
        <p role="status">
          Some 3D assets are unavailable. Save and reopen the project when the asset service
          returns.
        </p>
      )}
      <ServerProjectSession
        projectId={projectId}
        catalogue={catalogue.all}
        available={catalogue.available}
      />
    </>
  );
}

function ServerProjectSession({
  projectId,
  catalogue: initialCatalogue,
  available: initialAvailable,
}: {
  projectId: string;
  catalogue: readonly CatalogueAsset[];
  available: readonly CatalogueAsset[];
}) {
  const [catalogue, setCatalogue] = useState(initialCatalogue);
  const [available, setAvailable] = useState(initialAvailable);
  const editorAssets = useMemo(() => [...initialCatalogue, HOTSPOT_ASSET], [initialCatalogue]);
  const kinds = useMemo(
    () => new Map(editorAssets.map((asset) => [asset.id, asset.kind])),
    [editorAssets],
  );
  const [store] = useState(() => createDocumentStore(editorAssets));
  const [active, setActive] = useState<Active | null>(null);
  const [choosingBase, setChoosingBase] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const current = useRef<Active | null>(null);
  const retained = useRef<{
    accountId: string;
    recovery: RecoverySession;
  } | null>(null);
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [importError, setImportError] = useState("");
  const [status, setStatus] = useState<ServerSaveStatus>("saved");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const [departure, setDeparture] = useState<"home" | "logout" | "reload" | "publish" | null>(null);
  const [approval, setApproval] = useState<{
    owner: Active;
    revision: number;
    approved: boolean | null;
    pending: boolean;
  } | null>(null);
  const [requestApproval, setRequestApproval] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [importRecovery, setImportRecovery] = useState<Active | null>(null);
  const [importRecoveryBusy, setImportRecoveryBusy] = useState(false);
  const [pendingImportOwner, setPendingImportOwner] = useState<Active | null>(null);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const check = () =>
      void loadCreationHead(active.accountId, "import")
        .then((head) => {
          if (!cancelled && !active.controller.signal.aborted)
            setPendingImportOwner(head.state === "unacknowledged" ? active : null);
        })
        .catch(() => undefined);
    check();
    window.addEventListener("focus", check);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", check);
    };
  }, [active]);
  const [approvalVersion, setApprovalVersion] = useState(0);
  useEffect(() => {
    if (!active || status !== "saved") return;
    const controller = new AbortController();
    async function refreshApproval() {
      try {
        const revision = active!.session.getRecovery().serverSave?.revision;
        const value = await workspace.read(
          `/api/v1/projects/${encodeURIComponent(projectId)}/publication-readiness`,
          controller.signal,
          active!.accountId,
        );
        const identity = await accounts.getSession();
        // Approval belongs to one account and saved revision, never to later edits
        if (
          !controller.signal.aborted &&
          identity?.userId === active!.accountId &&
          !identity.mustChangePassword &&
          isRecord(value) &&
          "projectId" in value &&
          "revision" in value &&
          "approved" in value &&
          value.projectId === projectId &&
          value.revision === revision &&
          typeof revision === "number" &&
          (value.approved === null || typeof value.approved === "boolean")
        ) {
          let pending = false;
          if (value.approved === false && readField(value, "completionConfirmed") === true) {
            const submissions = await allPages((cursor) => reviews.submissions(projectId, cursor));
            const latest = submissions.sort((a, b) => b.sequence - a.sequence)[0];
            const review = latest ? await reviews.getReview(projectId, latest.submissionId) : null;
            pending =
              !!review?.isCurrentSubmission &&
              review.revision === revision &&
              !review.latestDecision;
          }
          if (!controller.signal.aborted)
            setApproval({
              owner: active!,
              revision,
              approved: value.approved,
              pending,
            });
        }
      } catch {
        // Submission and publication pages retain their authoritative checks if readiness is unavailable
      }
    }
    void refreshApproval();
    window.addEventListener("focus", refreshApproval);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refreshApproval);
    };
  }, [active, status, projectId, approvalVersion]);
  const canPublish =
    approval?.owner === active &&
    (approval?.approved === null ||
      (approval?.approved === true &&
        status === "saved" &&
        approval.revision === active?.session.getRecovery().serverSave?.revision));
  const awaitingApproval =
    approval?.owner === active &&
    approval.pending &&
    status === "saved" &&
    approval.revision === active?.session.getRecovery().serverSave?.revision;
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (retained.current) {
        event.preventDefault();
        event.returnValue = "Unsaved draft retained in this tab";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  async function install(next: Candidate, recover: boolean) {
    const { opened, controller } = next;
    const identity = await accounts.getSession();
    if (controller.signal.aborted) return;
    if (!identity || identity.mustChangePassword || identity.userId !== opened.accountId)
      throw new Error(
        "The account changed. Sign in with the original account and reopen this project.",
      );
    const recovery = recover ? next.recovery : null;
    const document = recovery?.document ?? opened.document;
    const options = { allowDraftLinks: !!recovery };
    const encoded = serializeProject(document, kinds, options);
    if (!encoded.ok) throw new Error(encoded.error.message);
    const loaded = store.loadProject(encoded.value, kinds, recovery?.history, options);
    if (!loaded.ok) throw new Error(loaded.error.message);
    const session = connectServerProjectSession({
      accountId: opened.accountId,
      store,
      assetKinds: kinds,
      revision: recovery?.serverSave?.revision ?? opened.revision,
      storageRevision: next.storageRevision,
      signal: controller.signal,
      onStatus: setStatus,
      ...(recovery ? { recovery } : {}),
    });
    const owner = {
      session,
      accountId: opened.accountId,
      orgId: identity.orgId,
      role: identity.role,
      controller,
      title: document.title,
    };
    current.current = owner;
    setActive(owner);
    setChoosingBase(needsBaseModel(opened.revision, identity.role, recover));
    setCandidate(null);
    retained.current = null;
    setError(recovery?.historyWarning ?? "");
  }

  useEffect(() => {
    const controller = new AbortController();
    let owner: Active | null = null;
    async function open() {
      setLoading(true);
      setError("");
      try {
        const identity = await accounts.getSession();
        if (controller.signal.aborted) return;
        if (!identity && !retained.current) {
          setSignedOut(true);
          return;
        }
        if (!identity || identity.mustChangePassword)
          throw new Error("Sign in before opening this project.");
        if (retained.current && identity.userId !== retained.current.accountId)
          throw new Error(
            "Sign in with the original account to recover the draft still held in this tab.",
          );
        const result = await readServerProject(
          projectId,
          identity.userId,
          kinds,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (!result.ok) throw new Error(result.error.message);
        if (!result.value.canEdit)
          throw new Error("This project is read-only. Your stored recovery copy was kept.");
        if (retained.current) {
          await install(
            {
              opened: result.value,
              recovery: retained.current.recovery,
              storageRevision: retained.current.recovery.revision,
              controller,
            },
            true,
          );
          owner = current.current;
          return;
        }
        const recovery = await loadRecoverySession(kinds, {
          accountId: identity.userId,
          projectId,
        });
        if (controller.signal.aborted) return;
        if (!recovery.ok) throw new Error(recovery.error.message);
        const next = {
          opened: result.value,
          recovery: recovery.value?.document ? recovery.value : null,
          storageRevision: recovery.value?.revision ?? 0,
          controller,
        };
        if (next.recovery) setCandidate(next);
        else {
          await install(next, false);
          owner = current.current;
        }
      } catch (cause) {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "Project could not be opened.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void open();
    return () => {
      controller.abort();
      // Includes a recovery choice made after open() finished.
      const closing = current.current?.controller === controller ? current.current : owner;
      if (closing) void closing.session.dispose();
    };
    // A fresh attempt owns its own cancellation boundary; install uses only that candidate and the stable store.
    // eslint-disable-next-line react-hooks-js/exhaustive-deps
  }, [projectId, attempt, store]);

  async function checkDraftAccount(owner: Active) {
    const identity = await accounts.getSession();
    if (owner.controller.signal.aborted) return null;
    if (
      identity?.userId === owner.accountId &&
      identity.orgId === owner.orgId &&
      identity.role === owner.role &&
      !identity.mustChangePassword
    )
      return identity;

    // Lock the live draft before awaiting account-scoped recovery storage
    retained.current = {
      accountId: owner.accountId,
      recovery: owner.session.getRecovery(),
    };
    owner.controller.abort();
    current.current = null;
    setActive(null);
    setDeparture(null);
    setLoading(true);
    const preserved = await owner.session.dispose();
    retained.current = preserved?.ok
      ? null
      : { accountId: owner.accountId, recovery: owner.session.getRecovery() };
    setLoading(false);
    if (!identity && preserved?.ok) setSignedOut(true);
    setError(
      preserved?.ok
        ? "Your account changed or expired. Sign in with the original account to reopen your retained draft."
        : "Your account changed or expired and recovery storage failed. Your draft is held only in this tab. Keep it open, sign in with the original account, then retry.",
    );
    return null;
  }

  useEffect(() => {
    if (!active) return;
    const owner = active;
    let checking = false;
    async function checkAccount() {
      if (checking || owner.controller.signal.aborted) return;
      checking = true;
      try {
        await checkDraftAccount(owner);
      } catch {
        // Offline editing retains the captured account; server writes also enforce that identity.
      } finally {
        checking = false;
      }
    }
    const warn = (event: BeforeUnloadEvent) => {
      if (owner.session.getStatus() !== "saved") {
        event.preventDefault();
        event.returnValue = "Unsaved changes";
      }
    };
    const hide = () => {
      owner.controller.abort();
      void owner.session.dispose();
    };
    const show = (event: PageTransitionEvent) => {
      if (event.persisted) location.reload();
    };
    window.addEventListener("focus", checkAccount);
    window.addEventListener("online", checkAccount);
    window.addEventListener("beforeunload", warn);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    const timer = setInterval(() => void checkAccount(), 15_000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", checkAccount);
      window.removeEventListener("online", checkAccount);
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
    };
  }, [active]);

  async function exportJson(json: string): Promise<boolean> {
    const title = store.getSnapshot().project?.title ?? "project";
    if (!("showSaveFilePicker" in window) || typeof window.showSaveFilePicker !== "function") {
      const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = projectFilename(title);
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setError(
        "Project download started. Verify the file; downloading does not confirm it was saved, so this tab stays open.",
      );
      return false;
    }
    const handle = await pickProjectDestination(projectFilename(title));
    if (!handle)
      throw new Error(
        "No file was saved. Choose a destination in a browser that supports saving files.",
      );
    await writeProjectFile(handle, json, await (await handle.getFile()).text());
    return true;
  }

  async function run(action: () => Promise<void>, reportError = setError) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    setImportError("");
    try {
      await action();
    } catch (cause) {
      if (!wasPickerCancelled(cause)) {
        reportError(
          cause instanceof Error ? cause.message : "The operation failed. Your draft was kept.",
        );
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function save(exportFile = false): Promise<boolean> {
    let saved = false;
    await run(async () => {
      if (!active || active.controller.signal.aborted) return;
      if (exportFile) {
        const document = store.getSnapshot().project;
        if (!document) return;
        const encoded = serializeProject(document, kinds);
        if (!encoded.ok) throw new Error(encoded.error.message);
        saved = await exportJson(encoded.value);
      } else {
        await active.session.flush();
        saved = active.session.getStatus() === "saved";
      }
    });
    if (saved && !active?.controller.signal.aborted) playUiSound("save");
    return saved;
  }

  async function recoverCommittedImport(owner: Active) {
    const head = await loadCreationHead(owner.accountId, "import");
    if (owner.controller.signal.aborted || head.state !== "unacknowledged") return false;
    setImportRecovery(owner);
    return true;
  }

  async function importFile(file: File) {
    await run(async () => {
      if (!active || active.controller.signal.aborted) {
        return;
      }
      if (file.size > MAX_PROJECT_BYTES) {
        throw new Error("Project JSON exceeds the 5 MiB file limit");
      }
      const imported = deserializeProject(await file.text(), kinds);
      if (!imported.ok) {
        throw new Error(imported.error.message);
      }
      const key = `spatia:uncertain-project-creation:${active.accountId}`;
      if (
        sessionStorage.getItem(key) !== null &&
        !readCreateOperation(
          localStorage,
          createOperationKey(active.accountId, "import"),
          active.accountId,
        )
      ) {
        throw new Error(
          "Review the earlier creation warning in All Projects before importing another file",
        );
      }
      // Keep this draft safe and import into a new project instead of overwriting it
      await active.session.flush();
      if (active.session.getStatus() !== "saved") {
        throw new Error("Save this project before importing another file");
      }
      const identity = await checkDraftAccount(active);
      if (!identity) {
        return;
      }
      if (await recoverCommittedImport(active)) return;
      const projectAccess = identity.orgId
        ? null
        : await workspace.read(`/api/v1/projects/${projectId}/assignments`);
      const organizationId =
        identity.orgId ??
        (isRecord(projectAccess) &&
        "organizationId" in projectAccess &&
        isId(projectAccess.organizationId)
          ? projectAccess.organizationId
          : null);
      if (!organizationId) {
        throw new Error("The project organisation could not be verified; your draft is unchanged");
      }
      const result = await sendCreateOperation(
        localStorage,
        createOperationKey(active.accountId, "import"),
        active.accountId,
        workspace.write,
        projectReceipt,
        {
          path: "/api/v1/projects",
          retainBody: false,
          retry: true,
          body: {
            title: imported.value.title,
            document: imported.value,
            orgId: organizationId,
          },
        },
      );
      if (result.kind === "rejected") {
        throw new Error(result.message);
      }
      // A lost receipt may already have created the project; keep the existing creation guard
      if (result.kind !== "confirmed" || !projectReceipt(result.value) || !isRecord(result.value)) {
        if (await recoverCommittedImport(active)) return;
        throw new Error(
          "Import could not be confirmed; select the same file again to safely retry this import.",
        );
      }
      const preserved = await active.session.prepareToLeave("save");
      if (!preserved.ok || !preserved.value) {
        throw new Error(
          "The imported project is in All Projects; keep this draft open until its save completes",
        );
      }
      await finishConfirmedCreation(
        localStorage,
        active.accountId,
        "import",
        result.value,
        workspace.write,
      );
      location.assign(`/?projectId=${encodeURIComponent(String(result.value.projectId))}`);
    }, setImportError);
  }

  function requestDeparture(destination: NonNullable<typeof departure>) {
    // Read the live save state so a just-made edit still gets its preservation prompt
    if (active?.session.getStatus() === "saved") {
      void leave("save", destination);
    } else {
      playUiSound("warning");
      setDeparture(destination);
    }
  }

  async function leave(choice: "save" | "recovery" | "export" | "cancel", destination = departure) {
    if (choice === "cancel") {
      setDeparture(null);
      return;
    }
    await run(async () => {
      if (!active || !destination) return;
      let result = await active.session.prepareToLeave(choice, exportJson);
      if (!result.ok) {
        if (choice === "recovery") {
          // Diagnose older live sessions too without replacing another tab's backup
          const stored = await loadRecoverySession(kinds, {
            accountId: active.accountId,
            projectId,
          });
          if (!stored.ok) throw new Error(stored.error.message);
          const currentRecovery = active.session.getRecovery();
          if ((stored.value?.revision ?? 0) !== currentRecovery.revision) {
            // An identical newer checkpoint already preserves this tab's complete recovery state
            const { revision: _storedRevision, ...savedCopy } = stored.value ?? { revision: 0 };
            const { revision: _currentRevision, ...currentCopy } = currentRecovery;
            if (JSON.stringify(savedCopy) === JSON.stringify(currentCopy))
              result = { ok: true, value: true };
            else
              throw new Error(
                "The browser backup changed in another tab. Export your changes before leaving.",
              );
          }
        }
        if (!result.ok) throw new Error(result.error.message);
      }
      if (!result.value)
        throw new Error("This editing session has ended. Export your changes before leaving.");
      active.controller.abort();
      await active.session.dispose();
      current.current = null;
      setActive(null);
      setDeparture(null);
      if (destination === "reload") {
        setAttempt((value) => value + 1);
        return;
      }
      if (destination === "logout") {
        // Recheck before changing cookies so a different account is never signed out here.
        const identity = await accounts.getSession();
        if (identity?.userId === active.accountId) await accounts.signOut(active.accountId);
      }
      location.assign(
        destination === "logout"
          ? "/login"
          : destination === "publish"
            ? `/publish?projectId=${encodeURIComponent(projectId)}`
            : reviewReturnUrl(new URLSearchParams(location.search), active.role),
      );
    });
  }

  const refreshVersion = useRef(0);
  async function refreshCatalogue() {
    const owner = current.current;
    if (!owner) return;
    const version = ++refreshVersion.current;
    const valid = () =>
      current.current === owner &&
      !owner.controller.signal.aborted &&
      version === refreshVersion.current;
    try {
      const identity = await checkDraftAccount(owner);
      if (!identity || !valid()) return;
      const [approved, retainedAssets] = await Promise.all([
        readServerAssets(owner.accountId, owner.controller.signal),
        readServerAssets(owner.accountId, owner.controller.signal, fetch, projectId),
      ]);
      if (!valid()) return;
      const next = [...(identity.developmentAssetsAllowed ? assets : []), ...approved];
      const all = [
        ...new Map(
          [...catalogue, ...next, ...retainedAssets].map((asset) => [asset.id, asset]),
        ).values(),
      ];
      if (JSON.stringify(all) !== JSON.stringify(catalogue)) {
        for (const asset of all) kinds.set(asset.id, asset.kind);
        store.updateCatalogue([...all, HOTSPOT_ASSET]);
        setCatalogue(all);
      }
      if (JSON.stringify(next) !== JSON.stringify(available)) setAvailable(next);
    } catch {
      if (valid()) setError("Could not refresh the asset library. Reopen it to retry.");
    }
  }

  async function chooseBaseModel(assetId: string) {
    await run(async () => {
      if (
        !active ||
        !available.some((asset) => asset.id === assetId && asset.kind === "environment")
      )
        return;
      if (!(await checkDraftAccount(active))) return;
      const result = store.setEnvironment(assetId);
      if (!result.ok) throw new Error(result.error.message);
      // Keep setup visible until the normal save session acknowledges the selected room.
      await active.session.flush();
      if (active.session.getStatus() !== "saved")
        throw new Error(
          "Your base model could not be saved. Retry to continue; your choice is kept in this browser.",
        );
      if (!(await checkDraftAccount(active))) return;
      setChoosingBase(false);
    });
  }

  if (signedOut) return <LoginRedirect />;
  const saveError = active && saveErrors[status];
  const backupConflict =
    error.includes("browser backup changed in another tab") ||
    error.includes("Recovery changed in another tab");
  // A 409 or rejected save stays paused, so a save on the way out cannot succeed: leaving goes
  // straight to the backup and export choices. Other failures still retry the save on exit
  const unsaved = Boolean(error) || status === "conflict" || status === "rejected";
  const loadingSaved = departure === "reload";
  return (
    <div className="server-editor-shell">
      {active ? (
        <App
          server={{
            assets: catalogue,
            selectionAssets: available,
            refreshCatalogue,
            store,
            title: active.title,
            dirty: status !== "saved",
            failed: ["failed", "conflict", "rejected", "invalid"].includes(status),
            saving: status === "saving",
            departing: departure !== null || busy || choosingBase,
            busy: busy || choosingBase,
            save,
            leave: () => requestDeparture("home"),
            importFile,
            ...(pendingImportOwner === active
              ? { recoverImport: () => setImportRecovery(active) }
              : {}),
            logout: () => requestDeparture("logout"),
            ...(!parseProgressContext(new URLSearchParams(location.search), projectId)
              ? {
                  publish: () => (canPublish ? setPublishOpen(true) : setRequestApproval(true)),
                  publishLabel: canPublish
                    ? "Publish"
                    : awaitingApproval
                      ? "Awaiting approval"
                      : "Request approval",
                  publishDisabled: false,
                }
              : {}),
          }}
        />
      ) : (
        <main className="editor-opening">
          {loading && (
            <span className="sr-only" role="status">
              Opening your project...
            </span>
          )}
          {!loading && !candidate && (
            <ChoiceDialog
              title="Couldn’t open your project"
              className="creator-recovery-dialog creator-opening-dialog"
              cancel={() => location.assign("/home")}
            >
              <p role="alert">{error || "Return to your projects and try opening it again."}</p>
              <div className="creator-recovery-actions">
                <div className="creator-recovery-versions">
                  <button onClick={() => location.assign("/home")}>Back to projects</button>
                  <button
                    className="creator-recovery-primary-action"
                    onClick={() => setAttempt((value) => value + 1)}
                  >
                    Retry opening
                  </button>
                </div>
              </div>
            </ChoiceDialog>
          )}
        </main>
      )}
      {active && choosingBase && (
        <BaseModelChooser
          assets={available}
          busy={busy}
          error={error}
          onContinue={(assetId) => void chooseBaseModel(assetId)}
          onCancel={() => setChoosingBase(false)}
        />
      )}
      {candidate && (
        <ChoiceDialog
          busy={busy}
          title="Recover your changes?"
          className="creator-recovery-dialog"
          cancel={() => {
            candidate.controller.abort();
            location.assign("/home");
          }}
        >
          <p>
            Open your browser backup or use the version saved to the server.{" "}
            <button
              className="creator-recovery-export"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const document = candidate.recovery?.document;
                  if (!document) return;
                  const encoded = serializeProject(document, kinds);
                  if (!encoded.ok) throw new Error(encoded.error.message);
                  await exportJson(encoded.value);
                })
              }
            >
              Export backup
            </button>
          </p>
          <div className="creator-recovery-actions">
            <div className="creator-recovery-versions">
              <button disabled={busy} onClick={() => void run(() => install(candidate, false))}>
                Use saved version
              </button>
              <button
                className="creator-recovery-primary-action"
                disabled={busy || !candidate.recovery?.serverSave}
                onClick={() => void run(() => install(candidate, true))}
              >
                Recover changes
              </button>
            </div>
          </div>
          {error && <p role="alert">{error}</p>}
        </ChoiceDialog>
      )}
      {active && importError && (
        <Dialog
          title="Import not confirmed"
          variant="account"
          hideFooterClose
          className="sp-account-confirmation creator-import-dialog"
          onClose={() => setImportError("")}
        >
          <section className="creator-import-recovery">
            <p className="creator-import-error" role="alert">
              {importError}
            </p>
            <div className="creator-recovery-actions creator-recovery-versions">
              <button type="button" onClick={() => setImportError("")}>
                Cancel
              </button>
              <button
                type="button"
                className="creator-recovery-primary-action"
                onClick={() => {
                  setImportError("");
                  document.getElementById("project-import")?.click();
                }}
              >
                Choose file
              </button>
            </div>
          </section>
        </Dialog>
      )}
      {active && importRecovery === active && (
        <Dialog
          title="Recover earlier import"
          closeDisabled={importRecoveryBusy}
          variant="account"
          hideFooterClose
          className="sp-account-confirmation creator-import-dialog"
          onClose={() => {
            if (!importRecoveryBusy) setImportRecovery(null);
          }}
        >
          <PendingCreateRecovery
            key={active.accountId}
            actorId={active.accountId}
            purpose="import"
            active={!busy}
            importOnly
            onBusyChange={setImportRecoveryBusy}
            prepareRecovered={async (value) => {
              active.controller.signal.throwIfAborted();
              const preserved = await active.session.prepareToLeave("save");
              if (!preserved.ok || !preserved.value)
                throw new Error(
                  "Save or export your current project before opening the imported project.",
                );
              active.controller.signal.throwIfAborted();
              return value;
            }}
            onRecovered={(value) => {
              if (!active.controller.signal.aborted)
                location.assign(`/?projectId=${encodeURIComponent(value.id)}`);
            }}
          />
        </Dialog>
      )}
      {publishOpen && active && (
        <PublishDialog
          key={`${projectId}:${active.accountId}`}
          actorId={active.accountId}
          save={active.session.flush}
          isSaved={() => active.session.getStatus() === "saved"}
          onClose={() => setPublishOpen(false)}
        />
      )}
      {requestApproval && active && (
        <RequestApproval
          key={`${projectId}:${active.accountId}`}
          projectId={projectId}
          actorId={active.accountId}
          save={active.session.flush}
          isSaved={(revision) =>
            active.session.getStatus() === "saved" &&
            active.session.getRecovery().serverSave?.revision === revision
          }
          onClose={() => setRequestApproval(false)}
          onSubmitted={(revision, approved) => {
            setApproval({
              owner: active,
              revision,
              approved: Boolean(approved),
              pending: !approved,
            });
            setApprovalVersion((value) => value + 1);
            if (approved) {
              setRequestApproval(false);
              setPublishOpen(true);
            }
          }}
        />
      )}
      {departure && (
        <ChoiceDialog
          busy={busy}
          title={
            backupConflict
              ? "Save a copy before leaving?"
              : unsaved
                ? loadingSaved
                  ? "Load the saved version?"
                  : "Leave without saving?"
                : "Are you sure?"
          }
          className="creator-recovery-dialog creator-exit-dialog"
          cancel={() => {
            if (!busy) setDeparture(null);
          }}
        >
          <p role={error.startsWith("Work is not fully preserved;") ? "alert" : undefined}>
            {backupConflict
              ? "Another tab has a different backup. Export this version to keep your changes."
              : unsaved
                ? "Your changes aren’t saved to the server. Keep a browser backup or"
                : "Your project will be saved before you exit."}
            {unsaved && !backupConflict && (
              <>
                {" "}
                <button
                  className="creator-recovery-export"
                  aria-label={loadingSaved ? "Export and Load" : "Export and Exit"}
                  disabled={busy}
                  onClick={() => void leave("export")}
                >
                  {loadingSaved ? "Export and load" : "Export and exit"}
                </button>
              </>
            )}
          </p>
          <div className="creator-recovery-actions">
            <div className="creator-recovery-versions">
              <button
                disabled={busy}
                onClick={() => void leave("cancel")}
                autoFocus
                data-initial-focus
              >
                {unsaved ? "Keep editing" : "Cancel"}
              </button>
              <button
                className="creator-recovery-primary-action"
                aria-label={
                  backupConflict
                    ? "Export and Exit"
                    : unsaved
                      ? loadingSaved
                        ? "Keep Recovery and Load"
                        : "Keep Recovery and Exit"
                      : undefined
                }
                disabled={busy}
                onClick={() =>
                  void leave(backupConflict ? "export" : unsaved ? "recovery" : "save")
                }
              >
                {busy
                  ? "Please wait..."
                  : backupConflict
                    ? "Export and exit"
                    : unsaved
                      ? loadingSaved
                        ? "Load with backup"
                        : "Leave with backup"
                      : "Exit"}
              </button>
            </div>
          </div>
          {error && !backupConflict && !error.startsWith("Work is not fully preserved;") && (
            <p role="alert">{error}</p>
          )}
        </ChoiceDialog>
      )}
      {active && (error || saveError) && !candidate && !departure && !choosingBase && (
        <div
          className="server-session-error"
          data-export-notice={
            !saveError && error?.startsWith("Project download started.") ? "true" : undefined
          }
        >
          <p role="alert">
            {error}
            {error && saveError && " "}
            {saveError}
          </p>
          {status === "conflict" && (
            // Reloads from the server; unsaved edits are offered back as a recovery copy first
            <button
              type="button"
              className="ui-button pill-button"
              disabled={busy}
              onClick={() => requestDeparture("reload")}
            >
              Load saved version
            </button>
          )}
        </div>
      )}
    </div>
  );
}
