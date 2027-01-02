# Working with threads

## Start a thread

Choose **New thread** and a project. On web or desktop, Shift-click to use the current project. Mobile reuses the last project unless you turn off **Settings → General → Use last project**.

Threads in one checkout share files and a branch. Choose **New worktree** for isolation, or **New thread in this worktree** in the branch toolbar to share one. On web and desktop, Shift-click several models in a new Git thread to give each the same prompt in its own worktree.

Press `Cmd/Ctrl+Enter` to send and open another draft or, from an idle thread, advance to the next thread. Add Shift if that's already your send shortcut.

### Start without a project

Pick **No project** (`mod+alt+n` on web or desktop). **Turn into project** keeps the scratch folder in place. Use [Git actions](./source-control.md#show-git-actions) → **Initialize Git** for version control. Deleting the thread leaves its folder under `~/.t3/scratch`. Scratch threads aren't available inside a Git-managed T3 data directory.

## Move or repair a thread

Choose **Move to project…** on an idle thread. The conversation, its side chats and [subagents](./subagents.md), and its link follow you. Files stay behind. A side chat or subagent that is still working, or a subagent with its own worktree, blocks the move. [Moving between machines](./remote-access.md#continue-a-thread-on-another-machine) can transfer files too.

For a missing workspace, restore it and choose **Check again**, **Choose folder** for a worktree, or **Continue without project** for an empty folder. **Change project folder** affects every thread using that project folder.

## Find and organize work

- Search by title, branch, PR, project or message with `Cmd/Ctrl+K` or mobile thread search. Quote an exact phrase. Missing results? On web or desktop check **Projects → All environments** beside Search. Drag the left window edge to restore a hidden sidebar.
- **Copy reference** prefers the PR. Use **Copy link** (**Copy thread** on mobile) for the conversation or **Copy other → Thread ID** for scripts.
- Pin or drag threads to reorder them. On mobile use **Arrange threads**. **Settings → General → Working section** moves busy threads out of Active until they finish or need you. **Boring sidebar (group by project)** disables this and manual thread ordering.
- Enable **Settings → Labs → Thread groups** on each machine. From the thread menu choose **Add to group**, **Move to group** or **Remove from group** (long-press → **More** on mobile). Use the group menu to start a thread, edit or ungroup. Reopen a settled member to find a fully settled group. Joining an entirely snoozed group can snooze the new member too.

## Settle, snooze, and archive

Use the thread menu. On web and desktop, `mod+z` undoes a change while the notice is visible.

- **Snooze** until a preset time, **Custom…** or **Indefinitely**. Work continues. Input requests, errors and messages can wake it early. Expand **Snoozed** in the sidebar and choose **Wake thread**. Edit presets in **Settings → Threads → Snooze options**.
- **Settle** keeps the thread searchable. Reopen from **Settled** or send a message. Idle terminals close and [settle actions](./t3-json.md) can run. Check [worktree cleanup](./project-settings.md#storage-cleanup) before leaving uncommitted work.
- **Archive** removes it from search and blocks messages, including scheduled tasks. Restore in **Settings → Archive**.

On web and desktop, drag from **Settle**, **Un-settle** or **Wake** across several rows. Press `Esc` to cancel.

![Dragging down from one thread's Settle button selects the threads below it; releasing settles all of them and the Settled count goes up](./images/drag-to-settle.webp)

## Scheduled task runs

Open **Scheduled Tasks** from the bottom of the sidebar to see every task.
Search by title, prompt, project, or schedule, filter by project, and
select a column header to sort. Select a task to open its page, which lists all
its runs, with the model and effort each one used, to search, filter by status,
and sort; select a run to open its chat.

## Group tickets under a parent

Give a ticket a **Parent** on its page, or use **Add sub-ticket** on the parent, to
group work that belongs together. A sub-ticket can have sub-tickets of its own, at any
depth. A board opens as a table: a parent row has a chevron that shows or hides its
sub-tickets, and its progress counts how many of its direct sub-tickets reached the
board's last column. Sorting a column reorders tickets next to their siblings, so a
sub-ticket always stays under its parent. Select a row to read the ticket in a panel
beside the table; the link to that view can be shared.

Choose **Kanban** at the top of a board for columns of cards. There, sub-tickets stay
off the board so it shows one card per piece of work, and **Show sub-tickets** in the
board's menu shows them all. Remove the parent to put a ticket back on the board, and
archiving a parent shows its sub-tickets again. Agents can set a parent when they
create or update a ticket, so one chat can drive a parent and delegate each sub-ticket.

## Pin a board

Choose **Pin to sidebar** in a board's menu, or the pin on its card in Boards,
to list it under **Boards** at the top of the sidebar on web and desktop. The
row opens the board and shows how many of its tickets need you. Right-click it,
or use the same menu, to unpin.

## Match another tracker's ticket keys

Tickets are numbered from 1 under their board's key, like `WEB-1`. To match an
issue tracker such as Linear, change the board's **Key** in its settings and a
ticket's number under **Key** on its page, so `ECO-1` becomes `EI-2911`. New
tickets continue from the board's highest number. An agent can renumber a
ticket for you.

## Work on a ticket

On web and desktop, choose **Start session** on a ticket to open a chat linked
to it. Where the chat works follows the project's **Workspace** setting: the
project's checkout, or a worktree of the ticket's own on the branch
`ticket/<key>`. Change it for a board under **Ticket workspaces** in the
board's settings, or for one ticket on its page. The agent reads the ticket
itself, so a short request is enough, such as "implement WEB-12" or "implement
WEB-12 using `$implement-ticket`". Put a repeatable process, like an implementation or review
loop, in a skill and name it in the request. To prefill that request for every
ticket on a board, set **New chat message** in the board's settings, such as
`Implement {key} ({title}) using $implement-ticket`. Several chats and skills
can work the same ticket over time.

A chat an agent starts or delegates joins a ticket only when the agent names
it, and a fork of a ticket chat stays on its ticket.

Moving a ticket between columns records progress and never starts an agent.
Decisions, findings, checks, and handoffs belong on the ticket; linked chats
contain the detailed conversations. Handoff comments start folded; open one to
read it.

## Link a pull request

Open PRs matching the branch link automatically. Right-click a PR link on web or desktop to link or unlink it. By default, seven idle days or a merged or closed PR can settle a thread. Other open linked PRs prevent PR-based settlement. Active work and pending input block automatic settlement.

Change the rules in **Settings → Threads** or choose the thread title → **Auto-settle behavior → Never**. See [PR watching](./source-control.md#linked-pull-requests-and-watching).

## Resume after a usage limit

Choose **Resume** in an empty composer after reset. If the provider gives a reset time, choose **Resume at reset** or **Snooze until reset**. Set defaults in **Settings → Threads**. A thread set to resume continues early once its usage readings show the used-up limit clearing. Choose **Cancel auto-resume** to stop retries.

- **Delegated work** can wait up to five minutes for a known quota reset. For longer waits, the parent receives the limit and reset time. Settling or archiving the parent prevents automatic retries of its local subagents. A **Resume at reset** choice on the child still applies. Cancel a task you’ve replaced so it stays stopped.
- **Workflow steps** follow the workflow’s retry policy. You can still choose **Resume at reset** on a specific step.

## Side chats

On web or desktop send `/side <question>` or `/btw <question>`, or select reply text and choose **Ask in side chat**. The side chat shares the parent's folder, permissions and starting context. Find it under **Side chats** in thread details or above the mobile composer. Choose **Add to chat** to bring back results. Deleting or archiving the parent also affects its side chats.

![The right panel, highlighted, open beside a thread. Its + button opens a new tab: Browser, Terminal, Files, Diff, Pull request, Linked items, Device, or Side chat](./images/right-panel.webp)

Side chats and [subagents](./subagents.md) open beside the thread. Cmd/Ctrl-click to open in the main view. Change the default in **Settings → Chat**. For a separate desktop window enable **Settings → Labs → Thread pop-out windows** and choose **Pop out into window** from the thread menu.
