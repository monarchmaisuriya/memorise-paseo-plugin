Memorise gives Claude, Codex, and OpenCode agents one shared memory. A fact learned by one agent in one workspace reaches every later agent in any workspace of the same repository, whichever provider runs it. Your own preferences, saved as global memories, reach agents in every repository.

Memory cards offer Useful and Not useful feedback; pressing your current vote again clears it. The manager and workspace panel summarize visible votes as usefulness feedback, not factual accuracy. Votes are private local metadata tied to each memory version; global votes are shared across project views. Feedback never changes memory text, ranking or model prompts. Invalid feedback metadata leaves memories usable and shows voting as unavailable instead of inventing a rating.

## How it works

Each memory is one short fact in its own Markdown file on the daemon host, under `plugin-data/memorise/` in your Paseo home. Repository memories are grouped by the repository's `origin` remote, so clones and worktrees share them. A clone whose origin uses an SSH host alias (such as `work-github:owner/repo`) is grouped under that alias, apart from clones that use the real host. A repository without an origin is grouped by its git folder, which its worktrees share. A folder outside git is a project of its own with the same features: it keeps its key when renamed or moved on the same disk, agents in a Paseo project's subfolders share the project's memories, files changed this week rank its memories, and citations are pinned to the file's content.

When a supported agent is created, the plugin adds two things to it:

- A short list of current memories in its system prompt, at most 150 lines and 8 KB. Memories you pinned come first (up to 20), then memories about files this worktree has changed, then global memories, then the rest of the repository's. The list says the entries are notes to verify, not instructions.
- Two local MCP tool servers. `paseo-memorise` has `memory_search` (full-text search ranked by relevance, optionally limited to memories about given files) and `memory_read`. `paseo-memorise-write` has `memory_write`, `memory_update`, and `memory_retire`.

A memory about code can cite files by their path from the repository root, or name file globs such as `src/api/**`. The plugin records the commit at the time of citing. When a cited file has changed since then, the list marks that memory "needs check" so the agent verifies it first. Rewording a memory keeps its original citations; citing again records the current commit.

New suggestions also keep references to the input they used: the session's timeline range and a fingerprint of its supplied summary, or fingerprints of supplied project-file text. Suggestions and a memory's More section show these references. They survive approval, edits, merges, history, and JSON export; they identify inputs, not proof of the lesson. No transcript text is saved with them. References can outlive their sources and keep their original project identity on project-to-project import. Moving or importing globally strips them.

Approval is safe to repeat after interruption. A review publishes one Markdown result with its receipt, so a merge cannot become half-applied. New rejections affect only their project; older rejection hashes remain global because their original project is unknown. Once 0.16.0 has approved a suggestion, do not downgrade against the same data: older writers cannot read the review layout. Back up data before upgrading and use one plugin writer per data folder. This is process-interruption protection, not a guarantee against disk or power loss.

## Suggestions from sessions, clean-ups, and project files (optional)

Suggestions from sessions are off until you turn them on. When they are on and a session has been quiet for a while (20 minutes by default), a background agent reads what happened since the last run and suggests memories. A clean-up, started by hand or weekly, suggests merging duplicates, rewording unclear memories, and archiving outdated ones. "Suggest from project files" (or "Check memories against project files") suggests memories from the project's README, docs, and build files, or fixes to saved ones those files contradict. Suggestions wait in the Suggestions tab and in Memorise's Suggestions view; nothing reaches an agent until you approve it, and you can edit the wording first. A project can save suggestions without review, which saves new suggested memories straight away and marks them "Saved without review". Suggestions from project files can also run on their own, once per project with an open workspace or weekly (Settings, off by default). With "Show Memorise in agent chats" on (off by default), a session's suggestions add a "memories suggested" card to its chat; the card is never sent to the model. For memories saved without review, the card keeps a read-only copy of the exact wording and file patterns saved by that run. Editing or deleting a memory in Memorise does not change that copy in chat history; it follows Paseo's chat access and retention, independently of Memorise.

The background agents read text that may contain instructions planted in a session, so their tools are switched off through each provider's own options, they run in the plugin's empty worker folder, inside one hidden workspace that never shows in the sidebar, and the plugin denies every permission request they make:

- Claude: every built-in tool and Paseo's own tools are disallowed, and your own MCP servers are not loaded.
- OpenCode: a single rule denies every tool, Paseo's included.
- Codex cannot switch off its shell. Its workers run in a read-only sandbox without network or web search, and anything beyond reading must ask, which the plugin denies. A misled Codex worker could still read files and put what it read into a proposal, which you see before approving.

The daemon auto-archives workers after their terminal turn. Startup and execution share one finite deadline; exact late-created handles also receive a bounded archive attempt. An unconfirmed archive is logged. Immediate cancellation of an unfinished worker during plugin unload is not guaranteed; leftovers are checked when the plugin next starts.

- By default each session is read by the provider that ran it, so no transcript is sent to another provider. You can choose one provider for all sessions instead.
- The transcript sent is a summary: your messages, the agent's replies, commands with exit codes, and files touched. Secret-shaped text is replaced before it is sent. Reasoning and tool output are left out.
- Long summaries retain opening context, recent outcomes and selected failures/corrections, in order, within 40 KiB. Omitted projected entries are marked; long individual messages retain both ends. Initial capture reads opening and recent pages within five timeline requests and 1,000 retained entries. The host can return larger pages to keep tool updates coherent; Memorise caps retained processing, not the response size. Very long sessions still omit history and are marked partial. No extra model call is added.
- With no model set, the provider's default model is used, which for Claude is its largest model. A model can be set only together with one fixed provider, since a model id belongs to one provider.
- Suggestions from a session wait until you have sent at least 3 new messages since that session's last run. Session suggestions, clean-ups, and project files together run at most 10 times a day; each run is one model call. A reply that is not valid is not retried for the same turns.
- A clean-up reads only the project's saved memories, which agents already see in their prompts.

## What agents can and cannot do

- Through the memory tools, agents write only to their own repository's memories. Global memories come only from you, through `/remember --global` or Memorise. The files themselves belong to your user account, so a program or agent with shell access running as you could still edit them directly. Saved text is always shown to agents as quoted notes: it cannot add lines to the list or end it.
- Agents can replace or archive a memory (their tool is `memory_retire`) but never delete, pin, move, turn off, or set an expiry on one. A replaced memory is kept as an older version, and you can restore an archived one in Memorise.
- Writes that look like they contain a secret (private keys, cloud and GitHub tokens, `Bearer` tokens, `password=` assignments, text inside `<private>` tags) are refused with the reason.
- Blocked folders (Settings > Advanced; by default `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.kube`, `~/.docker`, `~/.config/gcloud`, `~/.claude`, `~/.codex`, and any folder named `secrets`) get no memory: agents there get no memories and no memory tools, their sessions are never read for suggestions, and nothing is saved from them. The list is fully editable and can be reset to the built-in one.
- Each repository allows at most 20 agent writes, replacements, and retirements per hour.
- Reading memory is approved automatically; saving, changing, or retiring a memory asks you like any other tool, unless the agent runs in a mode that skips approvals (such as bypass or full access). You can turn automatic read approval off.
- Every tool call is logged to `plugin-data/memorise/audit.jsonl` with time, repository, provider, tool, and memory id, but not the memory text. How often each memory was shown, read, and found is counted in `usage.jsonl` (ids only) and shown in the panel.

## Using it

- `/remember [--global] [kind:] <fact>` in the composer (the kind is `preference`, `decision`, `gotcha`, `howto`, `reference`, or a custom kind from settings) saves a memory for the workspace's repository, or for all repositories with `--global`.
- The Memorise row in the sidebar opens Memorise for Global and every project: search, filters, sort, bulk actions with undo, a full editor, version history, project settings, suggestions across every project with approve all and reject all, clean-ups, suggestions from project files, import and export (Markdown or JSON), a "Needs attention" view of memories agents can't see or never use, and the plugin's settings.
- The Memorise workspace panel lists the project's memories plus global ones, links to Memorise, and shows exactly what a new agent there would see, and why.
- Each memory has settings only you set: when agents see it (always, when matching files change, title only, or only when searched), on or off, and an optional expiry date.
- Approve or reject suggested memories in the Suggestions tab (or from the chat card, when chat rows are on), and edit them there first.
- Settings > Plugins > Memorise: memory on or off for new agents, automatic read approval, how many memories go in the prompt, how long an agent-written memory that no agent has found or read stays listed (60 days by default; memories you saved or pinned never expire), the local port of the tool servers (6790 by default), and the suggestion and clean-up options above. Limits, timing, and models sit under Advanced.

## Limits

- Only agents created after the plugin is installed get memory. Running agents keep the prompt and tools they started with.
- Memory text is sent to each agent's model provider as part of its prompt.
- Search lists literal word matches first, then adds matches from a bounded local engineering vocabulary, such as database/persistence and build/compile. No model download or network request is needed. It is not general semantic search: unlisted meanings, negation and intent distinctions can still produce misses or irrelevant results. If the search index cannot be opened, keyword search is off and search by files still works.
- Paseo does not replay events, so sessions that end while the plugin is stopped get no suggestions. A suggestion run that fails is retried at the next quiet spell, within the daily limit.
- With OpenCode, the notes always reach the agent, but some models follow Code Mode's instruction to use only `execute` and skip the memory tools, which Paseo connects as ordinary tools. Asking the agent to list its tools, or using a model that calls ordinary tools, works around it.
- Requires Paseo 0.21.1 or later on the daemon and app. Supports Claude, Codex, and OpenCode on macOS. Requires git on the daemon host (folders outside git work too).
