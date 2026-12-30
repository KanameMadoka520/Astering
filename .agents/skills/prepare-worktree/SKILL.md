---
name: prepare-worktree
description: Prepare an isolated Astering 3.x Git worktree for a plan or branch.
---

# Prepare an Astering worktree

Read the root [instructions](../../../AGENTS.md). Check `git status --short --branch` and `git worktree list` before choosing an unused sibling directory and branch. Use the intended base revision, including any reviewed changes needed by the task.

~~~bash
git worktree add -b feat/example ../astering-example HEAD
cd ../astering-example
(cd web && pnpm install --frozen-lockfile --ignore-scripts)
~~~

Use the [build guide](../../../docs/build-3.md) for the actual dependency set. Copy a requested plan only. Keep the new directory separate from live configurations, credentials, private files and service mounts. Use independent local test data. Report the working directory to the user.

The [archived version](../../../compat/v81/) has its own instructions for the Go service and Vue client. The 3.x checkout does not need the legacy Mage bootstrap.
