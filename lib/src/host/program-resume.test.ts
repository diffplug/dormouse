import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  agentResumeCommand,
  createProgramResume,
  parseResumeReport,
  RESUME_TOKEN_RE,
} from './program-resume';

const TOKEN = 'dummy-token-replace-me';
const NOW = 1_795_543_200;
const UUID = '0b9f3c5e-1a2b-4c3d-8e9f-0123456789ab';
const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');

/** A body signed as the spec computes it: SHA-256 over `signed:token`, hex. */
function sign(signed: string, token = TOKEN): string {
  return `${signed}:mac=${createHash('sha256').update(`${signed}:${token}`).digest('hex')}`;
}
const argvOf = (...words: string[]) => words.map(b64).join(',');
const setBody = (pid: number, time: number, ...words: string[]) => sign(`pid=${pid}:time=${time}:argv=${argvOf(...words)}`);

describe('parseResumeReport', () => {
  it('matches the spec example mac', () => {
    const signed = 'pid=74877:time=1795543200:clear=1';
    expect(parseResumeReport(sign(signed), TOKEN, NOW)).toEqual({ kind: 'clear', pid: 74877, time: NOW });
  });

  it('decodes argv', () => {
    expect(parseResumeReport(setBody(10, NOW, 'claude', '--resume', UUID), TOKEN, NOW))
      .toEqual({ kind: 'set', pid: 10, time: NOW, argv: ['claude', '--resume', UUID] });
  });

  it('ignores a wrong token, a tampered body, a missing or non-final mac', () => {
    const body = setBody(10, NOW, 'claude', '--resume', UUID);
    expect(parseResumeReport(body, 'another-token-of-length', NOW)).toEqual({ kind: 'ignored' });
    expect(parseResumeReport(body.replace('pid=10', 'pid=11'), TOKEN, NOW)).toEqual({ kind: 'ignored' });
    expect(parseResumeReport(`pid=10:time=${NOW}:clear=1`, TOKEN, NOW)).toEqual({ kind: 'ignored' });
    expect(parseResumeReport(`${sign(`pid=10:time=${NOW}:clear=1`)}:x=1`, TOKEN, NOW)).toEqual({ kind: 'ignored' });
  });

  it('ignores a time outside the clock window', () => {
    expect(parseResumeReport(sign(`pid=10:time=${NOW - 61}:clear=1`), TOKEN, NOW)).toEqual({ kind: 'ignored' });
    expect(parseResumeReport(sign(`pid=10:time=${NOW + 60}:clear=1`), TOKEN, NOW).kind).toBe('clear');
  });

  it('rejects a signed report that breaks the grammar', () => {
    const rejected = { kind: 'rejected', pid: 10 };
    expect(parseResumeReport(sign(`pid=10:time=${NOW}:clear=1:clear=1`), TOKEN, NOW)).toEqual(rejected);
    expect(parseResumeReport(sign(`pid=10:time=${NOW}:clear=1:argv=${argvOf('x')}`), TOKEN, NOW)).toEqual(rejected);
    expect(parseResumeReport(sign(`pid=10:time=${NOW}`), TOKEN, NOW)).toEqual(rejected);
    expect(parseResumeReport(sign(`pid=10:time=${NOW}:argv=${argvOf('-x')}`), TOKEN, NOW)).toEqual(rejected);
    expect(parseResumeReport(sign(`pid=10:time=${NOW}:argv=${argvOf('bin/claude')}`), TOKEN, NOW)).toEqual(rejected);
    expect(parseResumeReport(sign(`pid=10:time=${NOW}:argv=${argvOf('a\nb')}`), TOKEN, NOW)).toEqual(rejected);
    expect(parseResumeReport(sign(`pid=10:time=${NOW}:argv=!!`), TOKEN, NOW)).toEqual(rejected);
    expect(parseResumeReport(sign(`pid=10:time=${NOW}:need=env:clear=1`), TOKEN, NOW)).toEqual(rejected);
    expect(parseResumeReport(sign(`pid=10:time=${NOW}:cwd=${b64('relative')}:clear=1`), TOKEN, NOW)).toEqual(rejected);
  });

  it('ignores unknown keys and accepts an absolute cwd', () => {
    expect(parseResumeReport(sign(`pid=10:time=${NOW}:future=x:cwd=${b64('/home/u')}:clear=1`), TOKEN, NOW).kind).toBe('clear');
  });
});

describe('agentResumeCommand', () => {
  it('accepts a registered invocation, by bare name or absolute path', () => {
    expect(agentResumeCommand(['claude', '--resume', UUID])).toBe(`claude --resume ${UUID}`);
    expect(agentResumeCommand(['/usr/local/bin/codex', 'resume', UUID])).toBe(`codex resume ${UUID}`);
    expect(agentResumeCommand(['C:\\Tools\\claude.exe', `--resume=${UUID}`])).toBe(`claude --resume ${UUID}`);
  });

  it('refuses any other command, extra flags included', () => {
    expect(agentResumeCommand(['nvim', '-S', 'Session.vim'])).toBeNull();
    expect(agentResumeCommand(['claude', '--resume', UUID, '--dangerously-skip-permissions'])).toBeNull();
    expect(agentResumeCommand(['claude', '--resume', 'not-a-uuid'])).toBeNull();
    expect(agentResumeCommand(['claude', '--resume', `${UUID};rm`])).toBeNull();
  });
});

describe('createProgramResume', () => {
  const setup = (alive = (_pid: number) => true) => {
    const onChange = vi.fn();
    const resume = createProgramResume({ onChange, now: () => NOW * 1000, isAlive: alive });
    return { resume, onChange };
  };
  const signedFor = (token: string, signed: string) => sign(signed, token);

  it('issues a fresh valid token per generation', () => {
    const { resume } = setup();
    const first = resume.spawned('a');
    const second = resume.spawned('a');
    expect(first).toMatch(RESUME_TOKEN_RE);
    expect(first).not.toBe(second);
  });

  it('keeps a report signed with its own generation token only', () => {
    const { resume, onChange } = setup();
    const token = resume.spawned('a');
    resume.spawned('b');
    const signed = `pid=10:time=${NOW}:argv=${argvOf('claude', '--resume', UUID)}`;
    resume.report('b', signedFor(token, signed));
    expect(onChange).not.toHaveBeenCalled();
    resume.report('a', signedFor(token, signed));
    expect(onChange).toHaveBeenCalledWith('a', `claude --resume ${UUID}`);
    expect(resume.command('a')).toBe(`claude --resume ${UUID}`);
  });

  it('drops the record on its owner clearing, a respawn, or forget', () => {
    const { resume, onChange } = setup();
    let token = resume.spawned('a');
    const set = signedFor(token, `pid=10:time=${NOW}:argv=${argvOf('claude', '--resume', UUID)}`);
    resume.report('a', set);
    resume.report('a', signedFor(token, `pid=11:time=${NOW}:clear=1`));
    expect(resume.command('a')).not.toBeNull();
    resume.report('a', signedFor(token, `pid=10:time=${NOW}:clear=1`));
    expect(resume.command('a')).toBeNull();
    expect(onChange).toHaveBeenLastCalledWith('a', null);

    resume.report('a', set);
    token = resume.spawned('a');
    expect(resume.command('a')).toBeNull();
    resume.report('a', signedFor(token, `pid=10:time=${NOW}:argv=${argvOf('claude', '--resume', UUID)}`));
    resume.forget('a');
    expect(resume.command('a')).toBeNull();
    expect(onChange).toHaveBeenLastCalledWith('a', null);
  });

  it('drops the record for an unregistered command or a rejected report', () => {
    const { resume } = setup();
    const token = resume.spawned('a');
    resume.report('a', signedFor(token, `pid=10:time=${NOW}:argv=${argvOf('claude', '--resume', UUID)}`));
    resume.report('a', signedFor(token, `pid=10:time=${NOW}:argv=${argvOf('nvim')}`));
    expect(resume.command('a')).toBeNull();
    resume.report('a', signedFor(token, `pid=10:time=${NOW}:argv=${argvOf('claude', '--resume', UUID)}`));
    resume.report('a', signedFor(token, `pid=10:time=${NOW}:clear=2`));
    expect(resume.command('a')).toBeNull();
  });

  it('ignores a report older than the pid last sent', () => {
    const { resume } = setup();
    const token = resume.spawned('a');
    resume.report('a', signedFor(token, `pid=10:time=${NOW}:argv=${argvOf('claude', '--resume', UUID)}`));
    resume.report('a', signedFor(token, `pid=10:time=${NOW - 1}:clear=1`));
    expect(resume.command('a')).not.toBeNull();
  });

  it('answers nothing, and drops the record, once the owner has exited', () => {
    const alive = new Set([10]);
    const { resume, onChange } = setup((pid) => alive.has(pid));
    const token = resume.spawned('a');
    resume.report('a', signedFor(token, `pid=10:time=${NOW}:argv=${argvOf('claude', '--resume', UUID)}`));
    expect(resume.command('a')).not.toBeNull();
    alive.delete(10);
    expect(resume.command('a')).toBeNull();
    expect(onChange).toHaveBeenLastCalledWith('a', null);
    resume.report('a', signedFor(token, `pid=12:time=${NOW}:argv=${argvOf('claude', '--resume', UUID)}`));
    expect(resume.command('a')).toBeNull();
  });
});
