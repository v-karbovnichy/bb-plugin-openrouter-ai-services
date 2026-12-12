// Diagnostic examples rendered from BB 0.51.0’s generateThreadMetadata and generateCommitMessage templates.
export const TEST_TITLE_PROMPT = `You create concise titles for coding tasks.
Reply with only the title: short, clear, sentence case, in the same language as the task. Keep it under about 40 characters; for scripts that do not separate words with spaces, that is roughly 20 characters. Summarize the task in your own words instead of copying its text. No quotes, no trailing punctuation, no explanation.

Consider the user's intent when titling to make it useful. For instance, if they detail specific tools to use to solve a problem, it is the problem that should be the title, not the tools that should be used.

Task:
I usually open a project from the list on the home screen. Since I imported our team's archive, the page stays blank for several seconds before the list appears. Once it appears, searching and opening projects both feel as quick as before. Could you check what takes so long on that first load and see if we can show the list sooner?

Write the title in the language the task's sentences are written in, keeping product names, code identifiers, commands, and quoted words as written.`;

export const TEST_COMMIT_PROMPT = `Write a concise git commit message for uncommitted changes.
Reply with only the commit message line, without quotes or explanation.
Rules:
- Use conventional commit style (feat|fix|refactor|test|docs|chore|perf|build|ci|style).
- Prefer specific types like feat/fix/refactor/test/docs/perf over chore.
- Use chore only for housekeeping (deps, tooling, CI, formatting, repo maintenance).
- Use imperative mood, max 72 characters.
- Single line only, no body.

Shortstat:
1 file changed, 3 insertions(+), 1 deletion(-)

Files (name-status):
M\tsrc/projects.ts

Patch excerpt:
diff --git a/src/projects.ts b/src/projects.ts
--- a/src/projects.ts
+++ b/src/projects.ts
@@ -1,3 +1,5 @@
 export function visibleProjects(projects: Project[], query: string) {
-  return projects;
+  const search = query.trim().toLowerCase();
+  if (!search) return projects;
+  return projects.filter(project => project.name.toLowerCase().includes(search));
 }`;
