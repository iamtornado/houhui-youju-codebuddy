# 第一次用 GitHub 提交改动

本页用一个独立分支说明本地改动如何进入主分支。请在自己有写权限的仓库或 fork 练习，不要直接在 `main` 上改代码。下面的命令假设当前目录是已经克隆的仓库，远端 `origin` 指向你有权推送的仓库。

## 1. 开一个工作区

从已有项目目录执行，先用 `git status --short` 确认没有要带入练习的未提交改动。

```bash
git fetch origin
git worktree add -b docs/git-pr-practice ../houhui-pr-practice origin/main
git worktree list
cd ../houhui-pr-practice
git branch --show-current
```

在 IDE 中打开新目录。原目录仍停留在原分支，两个目录可以同时打开。只需要一个工作目录时，也可以用 `git switch -c docs/git-pr-practice origin/main` 创建并切换分支，两种做法选一种。

## 2. 提交并推送

在新目录修改 `README.md` 中的一句说明，然后用下面的命令检查并提交。不要提交模型密钥、录音或本地设置。

```bash
git status --short
git diff -- README.md
git add -- README.md
git diff --cached --check
git diff --cached
git commit -m "docs: clarify local demo instructions"
git push -u origin docs/git-pr-practice
```

`commit` 保存本地版本，`push` 才把该分支送到 GitHub。第一次推送带 `-u`；以后同一分支可以直接用 `git push`。

## 3. 审查并合并

打开 GitHub 仓库的 **Pull requests → New pull request**，选择 `base: main`、`compare: docs/git-pr-practice`，确认差异后点 **Create pull request**。标题写改了什么，正文写为什么改，以及你实际执行了哪些验证。若使用 fork，先选好上游仓库和自己的 fork。

在 PR 页看 **Files changed** 和 **Checks**。如果有失败、待完成的必要检查或阻塞性评审，先在原分支修正并再次推送，再看最新提交的结果。满足仓库规则后，由有权限的人在 PR 页面选择 **Squash and merge → Confirm squash and merge**（或者仓库要求的合并方式）。合并完成后应看到 **Merged**。

在原工作区用 `git switch main` 和 `git pull --ff-only origin main` 获取合并结果（假设 `origin` 就是目标仓库）。如果使用 fork，把 `origin` 换成已经配置的上游远端名。确认练习目录没有未保存或未提交的改动，并关闭该 IDE 窗口后，原工作区可执行 `git worktree remove ../houhui-pr-practice` 释放目录；这个命令不删除远端分支。

参考：[Git worktree](https://git-scm.com/docs/git-worktree)、[创建 PR](https://docs.github.com/en/pull-requests/how-tos/create-pull-requests/creating-a-pull-request)、[合并 PR](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request)。
