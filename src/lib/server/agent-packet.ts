import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createAgentPacket, type RepositoryContext } from '../agent-packet';
import type { Session } from '../session';
import { ApiError } from './http';

const execute = promisify(execFile);
async function repositoryContext(): Promise<RepositoryContext> {
  const git = async (args: string[]) => (await execute('git', args, { cwd: process.cwd(), timeout: 5000, windowsHide: true })).stdout.trim();
  try {
    const [branch, commit, changes] = await Promise.all([git(['branch', '--show-current']), git(['rev-parse', 'HEAD']), git(['status', '--porcelain', '--untracked-files=no'])]);
    return { branch: branch || 'detached HEAD', commit, dirty: !!changes };
  } catch { return { branch: 'unknown', commit: 'unknown; verify repository revision manually', dirty: true }; }
}
export async function prepareAgentPacket(session: Session) {
  if (session.status !== 'captured' || !session.generatedTest) throw new ApiError('Finish a recording with a generated test before preparing an agent packet.');
  const repository = await repositoryContext();
  return { packet: createAgentPacket(session, repository), repository };
}
