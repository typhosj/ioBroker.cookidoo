'use strict';

// Builds the vis-2 widgets of src-widgets-ts into widgets/cookidoo. Run: npm run build:widgets

const { cpSync, existsSync, mkdirSync, rmSync, statSync } = require('node:fs');
const { execSync } = require('node:child_process');

const root = `${__dirname}/..`;
const srcTs = `${root}/src-widgets-ts/`;
const widgetTarget = `${root}/widgets/cookidoo`;

// npm is npm.cmd on Windows, which only runs through a shell. One command string, because Node 24
// deprecates an argument array together with `shell: true` (DEP0190). Every argument below is a
// fixed literal, never user input.
const npm = (args, cwd) => execSync(`npm ${args.join(' ')}`, { cwd, stdio: 'inherit' });

rmSync(`${srcTs}build`, { recursive: true, force: true });
rmSync(widgetTarget, { recursive: true, force: true });

// `ci`, not `install`: `install` may resolve newer patch versions than the lockfile pins, and a
// release would ship other versions than the tested ones.
// Again whenever the lockfile is newer than the installed tree (a merged Dependabot bump): npm
// writes node_modules/.package-lock.json at the end of every install.
const installed = `${srcTs}node_modules/.package-lock.json`;
const lockfile = `${srcTs}package-lock.json`;
if (!existsSync(installed) || statSync(lockfile).mtimeMs > statSync(installed).mtimeMs) {
    npm(['ci'], srcTs);
}
npm(['run', 'build'], srcTs);

mkdirSync(widgetTarget, { recursive: true });
for (const file of ['customWidgets.js', 'customWidgets.ssr.js', 'mf-manifest.json', 'mf-stats.json']) {
    if (existsSync(`${srcTs}build/${file}`)) {
        cpSync(`${srcTs}build/${file}`, `${widgetTarget}/${file}`);
    }
}
if (existsSync(`${srcTs}build/assets`)) {
    cpSync(`${srcTs}build/assets`, `${widgetTarget}/assets`, { recursive: true });
}
