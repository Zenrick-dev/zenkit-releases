---
name: git-worktrees
description: Work on a parallel branch in a dedicated working tree, instead of switching branches in the shared tree. Real isolation when more than one agent (or more than one task) is working in the same repository.
when_to_use: "Before starting any work in a repository that another agent, another session, or a background process may be using; when touching shared scope; when you need two versions of the code at the same time (compare, test, review PR without dropping what you're doing). Don't use for single-owner repos, one task at a time."
allowed-tools: Read, Glob, Grep, Bash
---

# Git — worktrees

> The classic mistake isn't using the wrong worktree. It's **not using one** and
> finding out later that the commit went to someone else's branch.

---

## 1. The problem this solves

A repository has **one** working tree, and `git checkout` moves the whole thing.
If two pieces of work happen in parallel — two agents, two sessions, you and a
background script — the second `checkout` hijacks the first one's tree.

The typical damage isn't losing a file. It's worse, because it goes unnoticed:

- One job's commit lands **on the other job's branch**.
- Unsaved changes from another task end up in your `git add .`.
- The test runs against the wrong branch's code and passes — or fails — for the
  wrong reason.

**Advisory locks warn, they do not isolate.** Any "who's working on what" system
is advisory: it warns, it doesn't prevent. What prevents it is Git, giving each
job its own tree.

---

## 2. How to do it

Always use absolute or dedicated directory paths (e.g. `.agent-worktrees/<task>` or `/tmp/worktrees/...`) rather than polluting parent folders:

```bash
# Create worktree in a dedicated directory
WORKTREE_PATH="$HOME/.agent-worktrees/$(basename $(git rev-parse --show-toplevel))--feat-minha-tarefa"
git worktree add "$WORKTREE_PATH" -b feat/minha-tarefa origin/main
cd "$WORKTREE_PATH" || exit 1
```

Work there like it's a clone: same history, same remotes, **independent files**.
When done and merged:

```bash
# Clean removal with prune to clear locks and stale references
git worktree remove "$WORKTREE_PATH" --force
git worktree prune
```

`git worktree list` shows what's open. For automated agents, script creation with lock checks to avoid concurrent collisions on the same branch.

---

## 3. The traps (all cost a lost session)

**Creating a worktree from inside a worktree.** Running the command from inside
`repo-feat-a` creates the new one *nested* there, and you end up with a tree
inside another and commits in unpredictable places. **Always create from the
main tree.**

**The environment is per worktree, not per repository.** Dependencies installed in
editable/linked mode (`pip install -e`, `npm link`, PYTHONPATH) point to the path
**where they were installed** — the main tree. Running the worktree's test with
the main tree's environment **tests the wrong code** and goes green while your
change isn't even loaded. Create the environment inside the worktree, or confirm
which path the module is being imported from before trusting the result.

**Hooks don't come for free.** Depending on how the repository configures hooks,
a new worktree may be born **without** the pre-commit/pre-push gate. Check before
trusting the gate, and don't discover that on push.

**Check the branch before committing.** `git branch --show-current`. It's one
line, and it's the difference between the right commit and the incident from
section 1.

**Removing the worktree doesn't delete the branch** — and it shouldn't. Delivered
work lives on the branch and in the PR; the worktree is just where it was done.

---

## 4. When NOT to use

Single-owner repo, one task at a time, no background process: worktree is
ceremony. Switching branches is enough, and one fewer tree is one fewer thing to
forget open.

The signal that it's past time to use one is simple: **you hesitated before
running `git checkout` because you weren't sure what was in the tree.** That
hesitation is the answer.

---

## 5. Never

- **Never** discard unsaved changes you didn't make (`git restore`,
  `git checkout <arquivo>`, blind `git stash`) to "clean the tree". That's
  someone else's uncommitted work until proven otherwise — open a worktree and
  leave it where it is.
- **Never** switch branches on the main tree to do parallel work. That's exactly
  the move section 1 describes.
- **Never** undo your own edit with `git checkout <arquivo>` when there were
  other uncommitted changes in the same file — the command takes everything with
  it. Make a backup copy before experimenting.
