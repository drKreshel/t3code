import {
  CommandId,
  MessageId,
  type ProjectId,
  type ThreadId,
  type RunId,
} from "@t3tools/contracts/baseSchemas";
import type { GitCommandError, VcsListRefsInput, VcsListRefsResult } from "@t3tools/contracts/git";
import type { TaskFolderError } from "@t3tools/contracts/workspaceFolders";
import {
  WorktreeMcpFailure,
  type WorktreeMcpContinuationStatus,
  type WorktreeMcpHandoffInput,
  type WorktreeMcpHandoffResult,
  type WorktreeMcpSetupScriptStatus,
  type WorktreeMcpStatusInput,
  type WorktreeMcpStatusResult,
} from "@t3tools/contracts/worktreeMcp";
import { isTemporaryWorktreeBranch } from "@t3tools/shared/git";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";

import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import { classifyProjectCheckout } from "../git/projectWorktree.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import type { McpInvocationScope, McpThreadInvocationScope } from "./McpInvocationContext.ts";
import { dispatchFailure, unavailable } from "./threadAccess.ts";

export class WorktreeMcpService extends Context.Service<
  WorktreeMcpService,
  {
    readonly handoff: (
      scope: McpInvocationScope,
      input: WorktreeMcpHandoffInput,
      activeRunId: RunId | null,
    ) => Effect.Effect<WorktreeMcpHandoffResult, WorktreeMcpFailure>;
    readonly status: (
      scope: McpInvocationScope,
      input: WorktreeMcpStatusInput,
    ) => Effect.Effect<WorktreeMcpStatusResult, WorktreeMcpFailure>;
    readonly listRefs: (
      input: Omit<VcsListRefsInput, "cwd"> & {
        readonly worktreePath: string | null;
        readonly workspaceRoot: string;
      },
    ) => Effect.Effect<VcsListRefsResult, GitCommandError | PlatformError.PlatformError>;
  }
>()("t3/mcp/WorktreeMcpService") {}

function failure(code: WorktreeMcpFailure["code"], message: string): WorktreeMcpFailure {
  return new WorktreeMcpFailure({ code, message });
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

type HandoffPlan =
  | {
      readonly kind: "create";
      readonly branch: string;
      readonly baseRef: string;
      readonly worktreeBaseRef: string;
      readonly baseRefName: string;
      readonly startFromOrigin: boolean;
      readonly startedFromOrigin: boolean;
      readonly preparedCheckout: GitVcsDriver.CreateWorktreeOptions["preparedCheckout"];
    }
  | {
      readonly kind: "attach";
      readonly checkout: {
        readonly path: string;
        readonly worktreePath: string | null;
        readonly refName: string;
      };
    };

const asOperationFailed = (prefix: string) =>
  Effect.mapError((error: unknown) =>
    failure("operation_failed", `${prefix}: ${errorMessage(error)}`),
  );

// The repository's hooks are its own code: below Full access, Git starts none of them.
const withRepositoryHooksFor = (projectCommands: Effect.Effect<TaskFolders.ProjectCommands>) =>
  Effect.provideServiceEffect(
    GitVcsDriver.RepositoryHooks,
    projectCommands.pipe(
      Effect.map((policy): GitVcsDriver.RepositoryHooksPolicy =>
        policy === "permitted" ? { _tag: "all" } : { _tag: "none" },
      ),
    ),
  );

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const gitDriver = yield* GitVcsDriver.GitVcsDriver;
  const setupScriptRunner = yield* ProjectSetupScriptRunner.ProjectSetupScriptRunner;
  const vcsStatusBroadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
  const taskFolders = yield* TaskFolders.TaskFolders;
  // The administrator's limit, fixed for the server's life as it is where turns start.
  const maxRuntimeMode = serverSettings.managedPolicy?.limits?.maxRuntimeMode;

  // Serialize handoffs per thread to avoid creating two worktrees and orphaning one.
  const handoffThreadsInFlight = new Set<string>();

  // Worktree tools require a live T3 caller, but may target another thread.
  const requireThreadScope = (scope: McpInvocationScope) =>
    scope.thread === undefined
      ? Effect.fail(
          failure(
            "thread_credential_required",
            "Worktree handoff and status need an agent running inside T3 Code.",
          ),
        )
      : Effect.succeed(scope as McpThreadInvocationScope);

  const requireCapability = (scope: McpInvocationScope) =>
    scope.capabilities.has("worktree")
      ? Effect.void
      : Effect.fail(
          failure("capability_denied", "This MCP credential does not grant worktree capabilities."),
        );

  const loadThread = (threadId: ThreadId) =>
    threadManagement.getThreadRecords(threadId, []).pipe(
      Effect.mapError((error) =>
        error._tag === "OrchestratorProjectionError"
          ? failure("thread_not_found", `Thread '${threadId}' was not found.`)
          : failure(
              "operation_failed",
              `Unable to read thread ${threadId}: ${errorMessage(error)}`,
            ),
      ),
      Effect.filterOrFail(
        (projection) => projection.thread.deletedAt === null,
        () => failure("thread_not_found", `Thread '${threadId}' was not found.`),
      ),
    );

  const loadProject = (threadId: ThreadId, projectId: ProjectId) =>
    projects.getById(projectId).pipe(
      asOperationFailed(`Unable to read project ${projectId}`),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              failure(
                "project_not_found",
                `Project '${projectId}' was not found for thread '${threadId}'.`,
              ),
            ),
          onSome: Effect.succeed,
        }),
      ),
    );

  const readDefaultStartFromOrigin = (projectId: ProjectId) =>
    serverSettings.getSettings.pipe(
      Effect.map(
        (settings) =>
          resolveProjectSettings(settings, projectId).settings.newWorktreesStartFromOrigin,
      ),
      asOperationFailed("Unable to read server settings"),
    );

  const handoffIds = (scope: McpThreadInvocationScope) =>
    random.uuidV4().pipe(
      Effect.map((uuid) => {
        const part = (kind: string, operation: string) =>
          [kind, "mcp", encodeURIComponent(scope.thread.providerSessionId), operation, uuid].join(
            ":",
          );
        return {
          commandId: CommandId.make(part("command", "worktree-handoff")),
          continuationMessageId: MessageId.make(part("message", "worktree-continuation")),
        };
      }),
      Effect.orDie,
    );

  // Create mode: resolve the new branch's start point. Only fails before
  // anything is written to disk.
  const planCreate = Effect.fn("WorktreeMcpService.planCreate")(function* (
    projectId: ProjectId,
    projectCwd: string,
    projectIsRepository: boolean,
    taskPlan: TaskFolders.TaskFolderPlan | null,
    input: WorktreeMcpHandoffInput,
    projectCommandsNow: Effect.Effect<TaskFolders.ProjectCommands>,
  ) {
    const withRepositoryHooksNow = withRepositoryHooksFor(projectCommandsNow);
    const branch = input.branch;
    if (branch === undefined) {
      return yield* failure(
        "invalid_request",
        "branch is required to create a worktree. To move into an existing worktree, pass attach:true with its path.",
      );
    }

    // Fail fast on an existing branch: the git driver keeps stderr out of its
    // errors, so `git worktree add` would fail opaquely. Existence uses the full
    // local branch list; the paginated search only adds the checkout location.
    const localBranchNames = projectIsRepository
      ? yield* gitWorkflow
          .listLocalBranchNames(projectCwd)
          .pipe(asOperationFailed("Unable to list branches"))
      : [];
    const blocking = yield* gitWorkflow.findBlockingBranch({
      cwd: projectCwd,
      branch,
      localBranchNames,
      // A task folder picks a free name when only the case differs.
      exactCase: taskPlan !== null,
    });
    if (blocking?.relation === "same") {
      const existingRef = yield* gitWorkflow
        .listRefs({ cwd: projectCwd, query: blocking.name, refKind: "local" })
        .pipe(
          Effect.map((result) =>
            result.refs.find((ref) => ref.name === blocking.name && ref.isRemote !== true),
          ),
          Effect.orElseSucceed(() => undefined),
        );
      const checkoutPath = existingRef?.worktreePath ?? null;
      return yield* failure(
        "invalid_request",
        `Branch '${blocking.name}' already exists${
          checkoutPath === null ? "" : ` and is checked out at '${checkoutPath}'`
        }. Choose a different branch name, or delete the existing branch${
          checkoutPath === null ? "" : " and its worktree"
        } first.${checkoutPath === null ? "" : " To move into that worktree instead, pass attach:true with its path."}`,
      );
    }

    // Task folders can flatten temporary names or let the project's layout choose the checkout.
    if (
      blocking !== undefined &&
      (taskPlan === null || (!taskPlan.laysOutFolder && !isTemporaryWorktreeBranch(branch)))
    ) {
      return yield* failure(
        "invalid_request",
        `Branch '${branch}' conflicts with existing branch '${blocking.name}'. Choose a different branch name.`,
      );
    }

    let baseRef = input.baseRef;
    if (baseRef === undefined && !projectIsRepository) {
      // Each repository starts from its own default branch.
      baseRef = "HEAD";
    } else if (baseRef === undefined) {
      const currentBranch = yield* gitWorkflow
        .currentBranch(projectCwd)
        .pipe(asOperationFailed("Unable to read the current branch"));
      if (currentBranch === null) {
        return yield* failure(
          "invalid_request",
          "Could not determine the current branch of the project workspace (detached HEAD?). Pass baseRef explicitly.",
        );
      }
      baseRef = currentBranch;
    }

    const startFromOrigin = input.startFromOrigin ?? (yield* readDefaultStartFromOrigin(projectId));

    let worktreeBaseRef = baseRef;
    let baseRefName = baseRef;
    let startedFromOrigin = false;
    let preparedCheckout: GitVcsDriver.CreateWorktreeOptions["preparedCheckout"];
    if (startFromOrigin && projectIsRepository) {
      if (taskPlan === null) {
        preparedCheckout = yield* gitWorkflow
          .prepareWorktreeCheckout(projectCwd, baseRef)
          .pipe(withRepositoryHooksNow);
      }
      const resolvedRemoteBase = yield* gitWorkflow
        .fetchWorktreeBaseCommit({ cwd: projectCwd, refName: baseRef })
        .pipe(
          withRepositoryHooksNow,
          asOperationFailed(`Unable to fetch the remote base of '${baseRef}'`),
        );
      if (resolvedRemoteBase !== null) {
        worktreeBaseRef = resolvedRemoteBase.commitSha;
        baseRefName = `refs/remotes/${resolvedRemoteBase.remoteRefName}`;
        startedFromOrigin = true;
      }
    }

    return {
      kind: "create",
      branch,
      baseRef,
      worktreeBaseRef,
      baseRefName,
      startFromOrigin,
      startedFromOrigin,
      preparedCheckout,
    } as const;
  });

  // Attach mode: the checkout already exists, typically made by a project's
  // own tooling. It may be the main project checkout, which is represented in
  // thread state by a null worktree path.
  const planAttach = Effect.fn("WorktreeMcpService.planAttach")(function* (
    projectCwd: string,
    input: WorktreeMcpHandoffInput,
  ) {
    const worktreePath = input.path;
    if (worktreePath === undefined) {
      return yield* failure(
        "invalid_request",
        "attach:true needs path, the absolute path of the project's main checkout or an existing worktree. t3_worktree_list shows them.",
      );
    }
    if (input.baseRef !== undefined || input.startFromOrigin !== undefined) {
      return yield* failure(
        "invalid_request",
        "baseRef and startFromOrigin only apply when creating a worktree; omit them with attach:true.",
      );
    }

    const checkout = yield* classifyProjectCheckout(projectCwd, worktreePath).pipe(
      Effect.provideService(GitVcsDriver.GitVcsDriver, gitDriver),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );
    if (checkout === null) {
      return yield* failure(
        "invalid_request",
        `'${worktreePath}' is not the project's main checkout or one of its git worktrees. t3_worktree_list shows them.`,
      );
    }

    const refName = yield* gitWorkflow
      .currentBranch(worktreePath)
      .pipe(asOperationFailed(`Unable to read the branch of '${worktreePath}'`));
    if (refName === null) {
      return yield* failure(
        "invalid_request",
        `Checkout '${worktreePath}' has no branch checked out (detached HEAD). Check out a branch there first.`,
      );
    }
    if (input.branch !== undefined && input.branch !== refName) {
      return yield* failure(
        "invalid_request",
        `Checkout '${worktreePath}' has branch '${refName}' checked out, not '${input.branch}'.`,
      );
    }

    return {
      kind: "attach",
      checkout: {
        path: worktreePath,
        worktreePath: checkout === "root" ? null : worktreePath,
        refName,
      },
    } as const;
  });

  const performHandoff = Effect.fn("WorktreeMcpService.performHandoff")(function* (
    scope: McpThreadInvocationScope,
    targetThreadId: ThreadId,
    input: WorktreeMcpHandoffInput,
    resumeRunId: RunId | null,
  ) {
    const workspaceChanged = (worktreePath: string | null) =>
      failure(
        "workspace_changed",
        `Thread '${targetThreadId}' moved to ${
          worktreePath === null ? "the project checkout" : `worktree '${worktreePath}'`
        } while this handoff was in progress.`,
      );

    const projection = yield* loadThread(targetThreadId);
    const previousWorktreePath = projection.thread.worktreePath;
    // An archived thread would accept the binding but refuse the continuation
    // message (and any other follow-up), so reject the handoff outright.
    if (projection.thread.archivedAt !== null) {
      return yield* failure(
        "invalid_request",
        `Thread '${targetThreadId}' is archived and cannot be handed off to another checkout.`,
      );
    }

    const project = yield* loadProject(targetThreadId, projection.thread.projectId);
    const projectCwd = project.workspaceRoot;
    // The agent asks, so its thread's modes decide what of the project's own code runs for it:
    // as they are when each piece is about to run, since the fetch in between can take a while.
    // A chat moved by another keeps its own link's fence too.
    const projectCommandsNow = Effect.all([
      loadThread(scope.thread.threadId),
      loadThread(targetThreadId),
    ]).pipe(
      Effect.map(([caller, target]): TaskFolders.ProjectCommands => {
        const forCaller = TaskFolders.projectCommandsForAgent(
          caller.thread.linkOrigin,
          caller.thread,
          maxRuntimeMode,
        );
        return forCaller === "permitted"
          ? TaskFolders.projectCommandsForLink(target.thread.linkOrigin)
          : forCaller;
      }),
      // A thread that cannot be read might be below Full access.
      Effect.orElseSucceed((): TaskFolders.ProjectCommands => "agent-below-full-access"),
    );
    const withRepositoryHooksNow = withRepositoryHooksFor(projectCommandsNow);

    // A project that tracks repositories moves into a task folder: its own folder, which need
    // not be a repository, and a worktree of each tracked one. The agent cannot pick
    // repositories, and attaching still needs a repository.
    const taskPlan = yield* taskFolders
      .plan({ projectId: project.id, uncapped: true })
      .pipe(asOperationFailed("Unable to read the project's repositories"));
    if (input.attach !== true) {
      yield* TaskFolders.requireSomeRepository(taskPlan).pipe(
        Effect.mapError((error) => failure("invalid_request", error.detail)),
      );
    }
    const projectIsRepository = taskPlan === null || taskPlan.projectIsRepository;
    // Not the full status, which scans the whole checkout.
    if (
      (input.attach === true || projectIsRepository) &&
      (yield* gitWorkflow
        .repositoryRoot(projectCwd)
        .pipe(asOperationFailed("Unable to read the project's repository"))) === null
    ) {
      return yield* failure(
        "invalid_request",
        `Project workspace '${projectCwd}' is not a git repository.`,
      );
    }

    const plan: HandoffPlan =
      input.attach === true
        ? yield* planAttach(projectCwd, input)
        : yield* planCreate(
            project.id,
            projectCwd,
            projectIsRepository,
            taskPlan,
            input,
            projectCommandsNow,
          );

    const ids = yield* handoffIds(scope);

    // Mask interruption after worktree creation through setup; binding can detach and interrupt the caller.
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const checkout =
          plan.kind === "attach"
            ? {
                ...plan.checkout,
                taskFolder: null,
                startedFromOrigin: false,
                leftOutDetail: undefined,
              }
            : yield* restore(
                Effect.suspend(
                  (): Effect.Effect<
                    {
                      readonly path: string;
                      readonly worktreePath: string;
                      readonly refName: string;
                      readonly taskFolder: string | null;
                      readonly startedFromOrigin: boolean;
                      // Set when a repository the project only contains could not get its worktree.
                      readonly leftOutDetail: string | undefined;
                    },
                    GitCommandError | TaskFolderError
                  > =>
                    taskPlan === null
                      ? gitWorkflow
                          .createWorktree(
                            {
                              cwd: projectCwd,
                              refName: plan.worktreeBaseRef,
                              newRefName: plan.branch,
                              baseRefName: plan.baseRefName,
                              path: null,
                            },
                            { preparedCheckout: plan.preparedCheckout },
                          )
                          .pipe(
                            Effect.map(({ worktree }) => ({
                              path: worktree.path,
                              worktreePath: worktree.path,
                              refName: worktree.refName,
                              taskFolder: null,
                              startedFromOrigin: plan.startedFromOrigin,
                              leftOutDetail: undefined,
                            })),
                          )
                      : taskFolders
                          .create({
                            plan: taskPlan,
                            branch: plan.branch,
                            projectStart: {
                              refName: plan.worktreeBaseRef,
                              baseRefName: plan.baseRefName,
                            },
                            baseBranch: input.baseRef,
                            startFromOrigin: plan.startFromOrigin,
                            projectCommands: projectCommandsNow,
                          })
                          .pipe(
                            Effect.map((created) => ({
                              path: created.taskFolder.projectPath,
                              worktreePath: created.taskFolder.projectPath,
                              refName: created.branch,
                              taskFolder: created.taskFolder.root,
                              // A layout command is handed the branch name, not the fetched commit.
                              startedFromOrigin:
                                !created.laidOutByProject &&
                                (plan.startedFromOrigin || created.repositoriesStartedFromOrigin),
                              leftOutDetail: TaskFolders.leftOutRepositoriesDetail(
                                created.skippedRepositories,
                              ),
                            })),
                          ),
                ).pipe(withRepositoryHooksNow, asOperationFailed("Unable to create the worktree")),
              );
        const checkoutPath = checkout.path;
        const worktreePath = checkout.worktreePath;

        const reportFailed = (logMessage: string) =>
          Effect.catchCause((cause: Cause.Cause<unknown>) => {
            const detail = errorMessage(Cause.squash(cause));
            return Effect.logWarning(logMessage, {
              threadId: targetThreadId,
              worktreePath,
              detail,
            }).pipe(Effect.as({ status: "failed", detail } as const));
          });

        const removeCreatedWorktree = Effect.suspend(
          (): Effect.Effect<unknown, GitCommandError | TaskFolderError> =>
            checkout.taskFolder === null
              ? gitWorkflow
                  .removeWorktree({ cwd: projectCwd, path: checkoutPath, force: true })
                  .pipe(
                    Effect.andThen(
                      Effect.suspend(() =>
                        gitWorkflow.deleteLocalBranch({
                          cwd: projectCwd,
                          refName: checkout.refName,
                          force: true,
                        }),
                      ),
                    ),
                  )
              : taskFolders.remove({
                  root: checkout.taskFolder,
                  force: true,
                  forget: true,
                  projectCommands: projectCommandsNow,
                  deleteBranch: checkout.refName,
                }),
        ).pipe(withRepositoryHooksNow, Effect.ignoreCause({ log: true }));

        const recheckAndBind = Effect.gen(function* () {
          // A concurrent UI binding may have landed during git work; do not orphan a second worktree.
          const recheck = yield* loadThread(targetThreadId);
          if (recheck.thread.worktreePath !== previousWorktreePath) {
            return yield* workspaceChanged(recheck.thread.worktreePath);
          }
          if (recheck.thread.archivedAt !== null) {
            return yield* failure(
              "invalid_request",
              plan.kind === "attach"
                ? `Thread '${targetThreadId}' was archived during the handoff; its workspace was not changed.`
                : `Thread '${targetThreadId}' was archived while the worktree was being created; the handoff was rolled back.`,
            );
          }
          return yield* threadManagement
            .dispatch({
              type: "thread.metadata.update",
              commandId: ids.commandId,
              threadId: targetThreadId,
              branch: checkout.refName,
              worktreePath,
              expectedWorktreePath: previousWorktreePath,
              // Binding detaches the session and ends the caller; a later send could lose the race.
              ...(resumeRunId === null
                ? {}
                : { continuation: { messageId: ids.continuationMessageId, resumeRunId } }),
            })
            .pipe(
              Effect.catchCause((cause) => {
                if (Cause.hasInterruptsOnly(cause)) {
                  return Effect.failCause(cause as Cause.Cause<never>);
                }
                const error = Cause.findErrorOption(cause);
                const reason = Option.isSome(error)
                  ? dispatchFailure(error.value).message
                  : unavailable().message;
                return Effect.fail(
                  failure(
                    "operation_failed",
                    `Unable to re-point the thread at the target checkout: ${reason}`,
                  ),
                );
              }),
            );
        }).pipe(
          // Any failure after creating the worktree removes it again, except interruption alone: the
          // binding may already have committed. An attached checkout belongs to whoever created it
          // and is never removed; a failed attach leaves the thread on its prior checkout.
          Effect.onError((cause) =>
            plan.kind === "attach" || Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : removeCreatedWorktree,
          ),
        );

        const bound = yield* recheckAndBind;
        const continuationRun = bound.storedEvents.find(
          ({ event }) =>
            event.type === "run.created" &&
            event.payload.userMessageId === ids.continuationMessageId,
        )?.event;
        const continuation: WorktreeMcpContinuationStatus =
          continuationRun?.type === "run.created"
            ? {
                status: "scheduled",
                delivery: continuationRun.payload.status === "queued" ? "queued" : "started",
              }
            : { status: "skipped" };

        yield* vcsStatusBroadcaster
          .refreshStatus(checkoutPath)
          .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach);

        let setupScript: WorktreeMcpSetupScriptStatus = { status: "skipped" };
        // An attached checkout was set up by whoever created it.
        const wantsSetupScript = input.runSetupScript ?? plan.kind === "create";
        const setupPermission = wantsSetupScript ? yield* projectCommandsNow : null;
        if (setupPermission === "permitted") {
          setupScript = yield* setupScriptRunner
            .runForThread({
              threadId: targetThreadId,
              projectId: projection.thread.projectId,
              projectCwd,
              worktreePath: checkoutPath,
              canWriteCommand: projectCommandsNow.pipe(
                Effect.map((policy) => policy === "permitted"),
              ),
              project: {
                id: project.id,
                workspaceRoot: project.workspaceRoot,
                scripts: project.scripts,
              },
            })
            .pipe(
              Effect.map((result): WorktreeMcpSetupScriptStatus =>
                result.status === "started"
                  ? {
                      status: "started",
                      scriptName: result.scriptName,
                      terminalId: result.terminalId,
                    }
                  : result.status === "skipped-for-link"
                    ? { status: "skipped" }
                    : { status: "no-script" },
              ),
              reportFailed("worktree handoff setup script failed"),
            );
        }

        const previousCheckoutNote =
          previousWorktreePath !== null && previousWorktreePath !== worktreePath
            ? ` The previous worktree '${previousWorktreePath}' was not removed.`
            : "";
        const result: WorktreeMcpHandoffResult = {
          threadId: targetThreadId,
          worktreePath,
          branch: checkout.refName,
          baseRef: plan.kind === "create" ? plan.baseRef : null,
          startedFromOrigin: plan.kind === "create" && checkout.startedFromOrigin,
          setupScript,
          continuation,
          note: `${
            targetThreadId === scope.thread.threadId
              ? continuation.status === "scheduled"
                ? `Handoff recorded. Changing the workspace ends this provider turn. The follow-up runs in the target checkout and picks up the conversation.${previousCheckoutNote}`
                : `Handoff recorded. The next message runs in the target checkout.${previousCheckoutNote}`
              : continuation.status === "scheduled"
                ? `Handoff recorded for thread '${targetThreadId}'. Any live provider session in that thread was detached, and the queued continuation will resume it in the target checkout.${previousCheckoutNote}`
                : `Handoff recorded for thread '${targetThreadId}'. Any live provider session in that thread was detached; it will use the target checkout when it next receives a message.${previousCheckoutNote}`
          }${
            setupPermission === "agent-below-full-access"
              ? " Project setup scripts do not run for a handoff from a thread below Full access."
              : ""
          }${checkout.leftOutDetail === undefined ? "" : ` ${checkout.leftOutDetail}`}`,
        };
        return result;
      }),
    );
  }, Effect.scoped);

  const handoff: WorktreeMcpService["Service"]["handoff"] = Effect.fn("WorktreeMcpService.handoff")(
    function* (callerScope, input, activeRunId) {
      yield* requireCapability(callerScope);
      const scope = yield* requireThreadScope(callerScope);
      const targetThreadId = input.threadId ?? scope.thread.threadId;
      // Acquire and register cleanup atomically so cancellation cannot strand the guard until restart.
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.suspend(() => {
          if (handoffThreadsInFlight.has(targetThreadId)) {
            return Effect.fail(
              failure(
                "handoff_in_progress",
                `A worktree handoff is already in progress for thread '${targetThreadId}'.`,
              ),
            );
          }
          handoffThreadsInFlight.add(targetThreadId);
          return restore(
            performHandoff(
              scope,
              targetThreadId,
              input,
              // The caller's run resumes only in its own thread.
              targetThreadId === scope.thread.threadId ? activeRunId : null,
            ),
          ).pipe(Effect.ensuring(Effect.sync(() => handoffThreadsInFlight.delete(targetThreadId))));
        }),
      );
    },
  );

  const isRepository = (cwd: string) =>
    gitWorkflow.repositoryRoot(cwd).pipe(Effect.map((root) => root !== null));

  // A removed worktree's leftover folder has no `.git`, so Git answers for a repository around it.
  const isOwnCheckout = (worktreePath: string) =>
    fileSystem
      .exists(path.join(worktreePath, ".git"))
      .pipe(
        Effect.flatMap((hasGit) => (hasGit ? isRepository(worktreePath) : Effect.succeed(false))),
      );

  const status: WorktreeMcpService["Service"]["status"] = Effect.fn("WorktreeMcpService.status")(
    function* (callerScope, input) {
      yield* requireCapability(callerScope);
      const scope = yield* requireThreadScope(callerScope);
      const targetThreadId = input.threadId ?? scope.thread.threadId;
      const projection = yield* loadThread(targetThreadId);
      const project = yield* loadProject(targetThreadId, projection.thread.projectId);

      const defaultStartFromOrigin = yield* readDefaultStartFromOrigin(project.id);
      const { worktreePath, branch: recordedBranch } = projection.thread;
      // The record follows HEAD only while a client watches it or at turn end; ask Git instead.
      const checkout = worktreePath ?? project.workspaceRoot;
      const checkedOutBranch = yield* gitWorkflow.currentBranch(checkout).pipe(
        Effect.filterOrElse(
          (branch) => branch !== null || recordedBranch === null,
          () =>
            // A project can be a subfolder of its repository, with no `.git` of its own.
            (worktreePath === null ? isRepository(checkout) : isOwnCheckout(checkout)).pipe(
              Effect.map((detached) => (detached ? null : recordedBranch)),
            ),
        ),
        Effect.orElseSucceed(() => recordedBranch),
      );
      if (
        worktreePath !== null &&
        checkedOutBranch !== null &&
        checkedOutBranch !== recordedBranch
      ) {
        // Publishing the branch lets WorktreeBranchSync update every thread on this worktree.
        yield* vcsStatusBroadcaster.refreshAfterCheckout(worktreePath);
      }

      const result: WorktreeMcpStatusResult = {
        threadId: targetThreadId,
        attached: worktreePath !== null,
        worktreePath,
        branch: checkedOutBranch,
        projectWorkspaceRoot: project.workspaceRoot,
        defaultStartFromOrigin,
      };
      return result;
    },
  );

  const listRefs: WorktreeMcpService["Service"]["listRefs"] = Effect.fn(
    "WorktreeMcpService.listRefs",
  )(function* ({ worktreePath, workspaceRoot, ...refs }) {
    // Storage cleanup removes a worktree but keeps its path on the thread; leftovers can keep the folder.
    if (
      worktreePath !== null &&
      worktreePath !== workspaceRoot &&
      (yield* fileSystem.exists(worktreePath))
    ) {
      const worktreeRefs = yield* gitWorkflow.listRefs({ ...refs, cwd: worktreePath });
      if (worktreeRefs.isRepo) {
        return worktreeRefs;
      }
    }
    return yield* gitWorkflow.listRefs({ ...refs, cwd: workspaceRoot });
  });

  return WorktreeMcpService.of({ handoff, status, listRefs });
});

export const layer: Layer.Layer<
  WorktreeMcpService,
  never,
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | Path.Path
  | ThreadManagementService.ThreadManagementService
  | ProjectService.ProjectService
  | ServerSettings.ServerSettingsService
  | GitWorkflowService.GitWorkflowService
  | GitVcsDriver.GitVcsDriver
  | ProjectSetupScriptRunner.ProjectSetupScriptRunner
  | VcsStatusBroadcaster.VcsStatusBroadcaster
  | TaskFolders.TaskFolders
> = Layer.effect(WorktreeMcpService, make);
