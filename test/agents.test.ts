import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import path from 'path';
import fs from 'fs';
import os from 'os';

import {
  writeAgentsFiles,
  renderAgentsSection,
  upsertSection,
  SECTION_START,
  SECTION_END
} from '../src/agents.js';
import { resolveGenerator } from '../src/generators.js';
import { runCli, type CliIO } from '../src/cli_runner.js';

let tmpDir: string;
let originalCwd: string;
let out: string[];
let err: string[];
let io: CliIO;

beforeEach(() => {
  originalCwd = process.cwd();
  tmpDir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'scg-agents-'))
  );
  process.chdir(tmpDir);
  out = [];
  err = [];
  io = { log: (m) => out.push(m), error: (m) => err.push(m) };
});

afterEach(() => {
  process.chdir(originalCwd);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function widget() {
  const dir = path.join(tmpDir, '.scg', 'widget');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'scaffold.json'),
    JSON.stringify({
      description: 'A widget',
      engine: 'EJS',
      outputDir: 'src/{{name:kebab}}',
      prompts: [
        {
          name: 'name',
          type: 'text',
          message: 'Widget name',
          required: true,
          positional: true
        },
        { name: 'kind', type: 'select', choices: ['a', 'b'], required: true },
        { name: 'withTest', type: 'confirm', default: false }
      ],
      structure: [
        { template: 'w.ejs', output: '{{name:pascal}}.ts' },
        {
          template: 't.ejs',
          output: '{{name:pascal}}.test.ts',
          when: 'withTest'
        }
      ]
    })
  );
}

describe('renderAgentsSection', () => {
  it('documents usage, inputs and files of each generator', () => {
    widget();
    const section = renderAgentsSection([resolveGenerator('widget', tmpDir)]);

    expect(section.startsWith(SECTION_START)).toBe(true);
    expect(section.endsWith(SECTION_END)).toBe(true);
    expect(section).toContain('### widget\n\nA widget');
    expect(section).toContain(
      'npx @tiveor/scg new widget <name> --kind=<a|b> [--withTest=<true|false>] --yes'
    );
    expect(section).toContain('- `name`: Widget name');
    expect(section).toContain('- `withTest` (default: false)');
    expect(section).toContain(
      '- `src/{{name:kebab}}/{{name:pascal}}.test.ts` (when withTest)'
    );
    expect(section).not.toMatch(/\n{3,}/);
  });
});

describe('upsertSection', () => {
  const section = `${SECTION_START}\nnew\n${SECTION_END}`;

  it('appends to existing content', () => {
    expect(upsertSection('# Notes\n\nKeep me.\n', section)).toBe(
      `# Notes\n\nKeep me.\n\n${section}\n`
    );
  });

  it('creates the content of an empty file', () => {
    expect(upsertSection('', section)).toBe(`${section}\n`);
  });

  it('replaces only what is between the markers', () => {
    const before = `# Top\n\n<!-- scg:start old text -->\nold\n${SECTION_END}\n\n# Bottom\n`;
    expect(upsertSection(before, section)).toBe(
      `# Top\n\n${section}\n\n# Bottom\n`
    );
  });
});

describe('writeAgentsFiles', () => {
  it('creates AGENTS.md when no instructions file exists', () => {
    widget();
    expect(writeAgentsFiles({ cwd: tmpDir })).toEqual([
      { file: 'AGENTS.md', status: 'created' }
    ]);
    expect(fs.readFileSync('AGENTS.md', 'utf8')).toContain('### widget');
  });

  it('updates every existing instructions file and is idempotent', () => {
    widget();
    fs.writeFileSync('AGENTS.md', '# Agents\n');
    fs.writeFileSync('CLAUDE.md', '# Claude\n');
    expect(writeAgentsFiles({ cwd: tmpDir }).map((r) => r.status)).toEqual([
      'updated',
      'updated'
    ]);
    expect(writeAgentsFiles({ cwd: tmpDir }).map((r) => r.status)).toEqual([
      'unchanged',
      'unchanged'
    ]);
    expect(
      fs
        .readFileSync('CLAUDE.md', 'utf8')
        .startsWith('# Claude\n\n<!-- scg:start')
    ).toBe(true);
  });

  it('documents only project generators unless asked otherwise', () => {
    widget();
    writeAgentsFiles({ cwd: tmpDir });
    expect(fs.readFileSync('AGENTS.md', 'utf8')).not.toContain(
      '### react-component'
    );

    writeAgentsFiles({ cwd: tmpDir, all: true });
    expect(fs.readFileSync('AGENTS.md', 'utf8')).toContain(
      '### react-component'
    );

    writeAgentsFiles({ cwd: tmpDir, generators: ['express-route'] });
    const text = fs.readFileSync('AGENTS.md', 'utf8');
    expect(text).toContain('### express-route');
    expect(text).not.toContain('### widget');
  });

  it('fails clearly when there is nothing to document', () => {
    expect(() => writeAgentsFiles({ cwd: tmpDir })).toThrow(
      /No project generators in \.scg\//
    );
    expect(() =>
      writeAgentsFiles({ cwd: tmpDir, generators: ['nope'] })
    ).toThrow(/Unknown generator "nope"/);
  });

  it('does not write in dry-run mode', () => {
    widget();
    expect(writeAgentsFiles({ cwd: tmpDir, dryRun: true })).toEqual([
      { file: 'AGENTS.md', status: 'created' }
    ]);
    expect(fs.existsSync('AGENTS.md')).toBe(false);
  });
});

describe('scg agents', () => {
  it('writes the chosen file and reports it', async () => {
    widget();
    expect(await runCli(['agents', '--file=docs/AI.md'], io)).toBe(0);
    expect(out).toEqual(['✔ docs/AI.md created']);
    expect(fs.existsSync('docs/AI.md')).toBe(true);
  });

  it('--check fails when the section is out of date and passes after updating', async () => {
    widget();
    expect(await runCli(['agents', '--check'], io)).toBe(1);
    expect(err).toEqual([
      'Agent instructions are out of date. Run: scg agents'
    ]);
    expect(fs.existsSync('AGENTS.md')).toBe(false);

    expect(await runCli(['agents'], io)).toBe(0);
    out = [];
    expect(await runCli(['agents', '--check'], io)).toBe(0);
    expect(out).toEqual(['= AGENTS.md is up to date']);
  });
});
