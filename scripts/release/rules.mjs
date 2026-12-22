// R1: the build for another person is made from a clean git tree, not from a working folder with data in it.
// Pure: the output of git in, a list of problems out.

/**
 * @param {{ porcelain: string; branch: string; head: string }} git `git status --porcelain`, the branch name, the short commit
 * @returns {string[]} problems; empty = the tree is clean and the build may go on
 */
export function findPreflightProblems(git) {
  const problems = [];
  const lines = git.porcelain.split('\n').map((l) => l.trimEnd()).filter(Boolean);
  if (lines.length > 0) {
    const shown = lines.slice(0, 8).join('; ');
    problems.push(`the git tree is not clean (${lines.length} changed or new files): ${shown}${lines.length > 8 ? '; ...' : ''}. Commit or remove them first: a build for another person comes only from a committed state.`);
  }
  if (git.branch === 'HEAD') problems.push('git is on a detached commit: switch to a branch or a tag first.');
  if (!/^[0-9a-f]{7,40}$/.test(git.head)) problems.push('the commit of the build could not be read.');
  return problems;
}
