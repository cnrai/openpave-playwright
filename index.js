#!/usr/bin/env node
/**
 * Playwright CLI Skill for OpenPAVE
 * 
 * Wraps Playwright CLI to provide browser automation capabilities:
 * - Take screenshots of web pages (with auth session support)
 * - Generate PDFs from web pages
 * - Generate test code via codegen
 * - Login to sites and save sessions for reuse
 * - Install and manage browsers
 * - Run Playwright tests
 * 
 * Requires: npx playwright (via npm install -g playwright or npx)
 * 
 * Uses the PAVE sandbox system command pattern (__ipc__('system.exec', cmd))
 * for invoking Playwright CLI commands.
 */

var fs = require('fs');
var path = require('path');

// Parse command line arguments
var args = process.argv.slice(2);

// ===================================================================
// Session storage directory
// ===================================================================

var SESSIONS_DIR = path.join(
  process.env.HOME || process.env.USERPROFILE || '/tmp',
  '.pave', 'playwright', 'sessions'
);

function parseArgs() {
  var parsed = {
    command: null,
    positional: [],
    options: {}
  };

  for (var i = 0; i < args.length; i++) {
    var arg = args[i];

    if (arg.startsWith('-')) {
      if (arg.startsWith('--')) {
        var eqIdx = arg.indexOf('=');
        if (eqIdx !== -1) {
          parsed.options[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
        } else if (i + 1 < args.length && !args[i + 1].startsWith('-')) {
          parsed.options[arg.slice(2)] = args[i + 1];
          i++;
        } else {
          parsed.options[arg.slice(2)] = true;
        }
      } else {
        var flag = arg.slice(1);
        if (i + 1 < args.length && !args[i + 1].startsWith('-')) {
          parsed.options[flag] = args[i + 1];
          i++;
        } else {
          parsed.options[flag] = true;
        }
      }
    } else if (!parsed.command) {
      parsed.command = arg;
    } else {
      parsed.positional.push(arg);
    }
  }

  return parsed;
}

// ===================================================================
// System command execution (sandbox compatible)
// ===================================================================

/**
 * Execute a shell command and return stdout.
 * Uses __ipc__ for sandbox, throws if not available.
 *
 * IMPORTANT: The PAVE sandbox sets NODE_OPTIONS=--jitless which disables
 * WebAssembly. Playwright's undici HTTP client requires WebAssembly.
 * We must unset NODE_OPTIONS before running any playwright command so
 * the child Node.js process starts without --jitless.
 */
function execCommand(cmd, options) {
  options = options || {};

  if (typeof __ipc__ === 'function') {
    // Unset NODE_OPTIONS to prevent --jitless from propagating to
    // child node processes (playwright requires WebAssembly).
    var safeCmd = 'unset NODE_OPTIONS; ' + cmd;
    var result = __ipc__('system.exec', safeCmd);
    if (result.err) {
      throw new Error(result.err);
    }
    if (!result.stdout && result.stderr && !options.ignoreStderr) {
      if (result.exitCode && result.exitCode !== 0) {
        throw new Error(result.stderr);
      }
    }
    return {
      stdout: result.stdout || '',
      stderr: result.stderr || '',
      exitCode: result.exitCode || 0
    };
  }

  throw new Error('System command execution not available. Run this via: pave run playwright');
}

/**
 * Execute and return just stdout (convenience)
 */
function exec(cmd, options) {
  return execCommand(cmd, options).stdout;
}

// ===================================================================
// Path helpers
// ===================================================================

function resolvePath(inputPath) {
  if (path.isAbsolute(inputPath)) {
    return inputPath;
  }
  return path.join(process.cwd(), inputPath);
}

function ensureDir(dirPath) {
  try {
    exec('mkdir -p "' + dirPath + '"');
  } catch (e) {
    // Directory may already exist
  }
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  var k = 1024;
  var sizes = ['B', 'KB', 'MB', 'GB'];
  var i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

/**
 * Get real file size using system stat command.
 * The sandbox's fs.statSync returns size: 0 (hardcoded), so we use
 * the host's stat command instead.
 */
function getFileSize(filePath) {
  try {
    var output = exec('stat -f "%z" "' + filePath + '" 2>/dev/null || stat --format="%s" "' + filePath + '" 2>/dev/null').trim();
    var size = parseInt(output, 10);
    return isNaN(size) ? 0 : size;
  } catch (e) {
    return 0;
  }
}

// ===================================================================
// Playwright detection
// ===================================================================

function findPlaywright() {
  try {
    var version = exec('npx playwright --version 2>/dev/null').trim();
    if (version) {
      return { cmd: 'npx playwright', version: version };
    }
  } catch (e) {}

  try {
    var version2 = exec('playwright --version 2>/dev/null').trim();
    if (version2) {
      return { cmd: 'playwright', version: version2 };
    }
  } catch (e) {}

  return null;
}

function requirePlaywright() {
  var pw = findPlaywright();
  if (!pw) {
    console.error('Playwright is not installed.');
    console.error('');
    console.error('Install with:');
    console.error('  npm install -g playwright');
    console.error('');
    console.error('Then install browsers:');
    console.error('  npx playwright install');
    console.error('');
    throw new Error('Playwright not found');
  }
  return pw;
}

// ===================================================================
// Shell argument escaping
// ===================================================================

function shellEscape(str) {
  if (!str) return "''";
  return "'" + str.replace(/'/g, "'\\''") + "'";
}

// ===================================================================
// Session management helpers
// ===================================================================

/**
 * Get the file path for a named session.
 * Sessions are stored in ~/.pave/playwright/sessions/<name>.json
 */
function getSessionPath(name) {
  return path.join(SESSIONS_DIR, name + '.json');
}

/**
 * Resolve a --session value to an absolute file path.
 * If it looks like a bare name (no path separators, no .json), treat
 * it as a named session stored in SESSIONS_DIR.
 * Otherwise treat it as a file path.
 */
function resolveSessionPath(value) {
  if (!value) return null;
  // Bare name (e.g. "linkedin", "github")
  if (value.indexOf('/') === -1 && value.indexOf('\\') === -1 && !value.endsWith('.json')) {
    return getSessionPath(value);
  }
  // File path
  return resolvePath(value);
}

/**
 * List all saved sessions.
 * Returns array of { name, path, size, modified }.
 */
function listSessions() {
  var sessions = [];
  try {
    var files = exec('ls -1 "' + SESSIONS_DIR + '" 2>/dev/null').trim();
    if (!files) return sessions;
    var names = files.split('\n');
    for (var i = 0; i < names.length; i++) {
      var f = names[i].trim();
      if (!f.endsWith('.json')) continue;
      var name = f.replace(/\.json$/, '');
      var fullPath = path.join(SESSIONS_DIR, f);
      var size = getFileSize(fullPath);
      var mtime = '';
      try {
        mtime = exec('stat -f "%Sm" -t "%Y-%m-%d %H:%M" "' + fullPath + '" 2>/dev/null || stat --format="%y" "' + fullPath + '" 2>/dev/null').trim();
        // Truncate to minute precision if linux format
        if (mtime.length > 16) mtime = mtime.slice(0, 16);
      } catch (e) {}
      sessions.push({ name: name, path: fullPath, size: size, modified: mtime });
    }
  } catch (e) {}
  return sessions;
}

// ===================================================================
// Shared option builder: appends common flags supported by
// screenshot, pdf, codegen, and open commands.
// ===================================================================

function appendCommonOpts(cmd, opts) {
  // Browser
  if (opts.browser || opts.b) {
    cmd += ' --browser ' + shellEscape(opts.browser || opts.b);
  }
  // Channel (chrome, chrome-beta, msedge-dev, etc.)
  if (opts.channel) {
    cmd += ' --channel ' + shellEscape(opts.channel);
  }
  // Device emulation
  if (opts.device || opts.d) {
    cmd += ' --device ' + shellEscape(opts.device || opts.d);
  }
  // Viewport
  if (opts.viewport) {
    cmd += ' --viewport-size ' + shellEscape(opts.viewport);
  }
  // Color scheme
  if (opts['color-scheme']) {
    cmd += ' --color-scheme ' + shellEscape(opts['color-scheme']);
  }
  // Language / locale
  if (opts.lang) {
    cmd += ' --lang ' + shellEscape(opts.lang);
  }
  // Timezone
  if (opts.timezone) {
    cmd += ' --timezone ' + shellEscape(opts.timezone);
  }
  // Geolocation
  if (opts.geolocation) {
    cmd += ' --geolocation ' + shellEscape(opts.geolocation);
  }
  // User agent
  if (opts['user-agent']) {
    cmd += ' --user-agent ' + shellEscape(opts['user-agent']);
  }
  // Ignore HTTPS errors
  if (opts['ignore-https-errors']) {
    cmd += ' --ignore-https-errors';
  }
  // Block service workers
  if (opts['block-service-workers']) {
    cmd += ' --block-service-workers';
  }
  // Proxy
  if (opts['proxy-server']) {
    cmd += ' --proxy-server ' + shellEscape(opts['proxy-server']);
  }
  if (opts['proxy-bypass']) {
    cmd += ' --proxy-bypass ' + shellEscape(opts['proxy-bypass']);
  }
  // Timeout
  if (opts.timeout) {
    cmd += ' --timeout ' + shellEscape(opts.timeout);
  }
  // User data dir (persistent browser profile)
  if (opts['user-data-dir']) {
    cmd += ' --user-data-dir ' + shellEscape(resolvePath(opts['user-data-dir']));
  }

  // --- Session / storage state ---
  // --session <name>  is a convenience alias: resolves to a stored session file
  // --load-storage / --save-storage are raw Playwright flags
  var loadStorage = opts['load-storage'];
  var saveStorage = opts['save-storage'];

  // --session <name> implies both load (if exists) and save
  if (opts.session) {
    var sessPath = resolveSessionPath(opts.session);
    // Always save after the command so the session stays fresh
    saveStorage = sessPath;
    // Only load if file already exists
    try {
      if (fs.existsSync(sessPath)) {
        loadStorage = sessPath;
      }
    } catch (e) {}
  }

  if (loadStorage) {
    var lp = resolvePath(loadStorage);
    cmd += ' --load-storage ' + shellEscape(lp);
  }
  if (saveStorage) {
    var sp = resolvePath(saveStorage);
    ensureDir(path.dirname(sp));
    cmd += ' --save-storage ' + shellEscape(sp);
  }

  // HAR recording
  if (opts['save-har']) {
    cmd += ' --save-har ' + shellEscape(resolvePath(opts['save-har']));
  }
  if (opts['save-har-glob']) {
    cmd += ' --save-har-glob ' + shellEscape(opts['save-har-glob']);
  }

  return cmd;
}

/**
 * Append wait options (screenshot / pdf)
 */
function appendWaitOpts(cmd, opts) {
  if (opts['wait-for-selector']) {
    cmd += ' --wait-for-selector ' + shellEscape(opts['wait-for-selector']);
  }
  if (opts['wait-for-timeout']) {
    cmd += ' --wait-for-timeout ' + shellEscape(opts['wait-for-timeout']);
  }
  return cmd;
}

// ===================================================================
// Command: version
// ===================================================================

function cmdVersion(opts) {
  var pw = requirePlaywright();

  if (opts.json) {
    console.log(JSON.stringify({ version: pw.version, command: pw.cmd }, null, 2));
  } else {
    console.log('Playwright ' + pw.version);
    console.log('Command: ' + pw.cmd);
  }
}

// ===================================================================
// Command: screenshot
// ===================================================================

function cmdScreenshot(opts, url, filename) {
  if (!url) {
    throw new Error('URL is required. Usage: playwright screenshot <url> [filename]');
  }

  var pw = requirePlaywright();

  // Default output filename
  if (!filename) {
    try {
      var hostname = url.replace(/^https?:\/\//, '').replace(/[\/\?#:].*/g, '');
      filename = 'tmp/screenshot-' + hostname + '-' + Date.now() + '.png';
    } catch (e) {
      filename = 'tmp/screenshot-' + Date.now() + '.png';
    }
  }

  var outputPath = resolvePath(filename);
  ensureDir(path.dirname(outputPath));

  // Build command
  var cmd = pw.cmd + ' screenshot';

  // Full page
  if (opts['full-page'] || opts.full) {
    cmd += ' --full-page';
  }

  // Common options (browser, device, session, proxy, etc.)
  cmd = appendCommonOpts(cmd, opts);
  cmd = appendWaitOpts(cmd, opts);

  cmd += ' ' + shellEscape(url) + ' ' + shellEscape(outputPath);

  // Execute
  var result = execCommand(cmd, { ignoreStderr: true });

  // Check result
  if (fs.existsSync(outputPath)) {
    var fileSize = getFileSize(outputPath);

    if (opts.json) {
      var jsonResult = {
        success: true,
        url: url,
        path: outputPath,
        size: fileSize,
        sizeHuman: formatBytes(fileSize)
      };
      if (opts.session) jsonResult.session = opts.session;
      console.log(JSON.stringify(jsonResult, null, 2));
    } else {
      console.log('Screenshot saved: ' + outputPath);
      console.log('  URL: ' + url);
      console.log('  Size: ' + formatBytes(fileSize));
      if (opts.browser || opts.b) console.log('  Browser: ' + (opts.browser || opts.b));
      if (opts.device || opts.d) console.log('  Device: ' + (opts.device || opts.d));
      if (opts['full-page'] || opts.full) console.log('  Full page: yes');
      if (opts.session) console.log('  Session: ' + opts.session);
    }
  } else {
    throw new Error('Screenshot failed - output file not created. Stderr: ' + (result.stderr || 'none'));
  }
}

// ===================================================================
// Command: pdf
// ===================================================================

function cmdPdf(opts, url, filename) {
  if (!url) {
    throw new Error('URL is required. Usage: playwright pdf <url> [filename]');
  }

  var pw = requirePlaywright();

  if (!filename) {
    try {
      var hostname = url.replace(/^https?:\/\//, '').replace(/[\/\?#:].*/g, '');
      filename = 'tmp/page-' + hostname + '-' + Date.now() + '.pdf';
    } catch (e) {
      filename = 'tmp/page-' + Date.now() + '.pdf';
    }
  }

  var outputPath = resolvePath(filename);
  ensureDir(path.dirname(outputPath));

  var cmd = pw.cmd + ' pdf';

  // Paper format (Letter, A4, etc.)
  if (opts['paper-format']) {
    cmd += ' --paper-format ' + shellEscape(opts['paper-format']);
  }

  cmd = appendCommonOpts(cmd, opts);
  cmd = appendWaitOpts(cmd, opts);

  cmd += ' ' + shellEscape(url) + ' ' + shellEscape(outputPath);

  var result = execCommand(cmd, { ignoreStderr: true });

  if (fs.existsSync(outputPath)) {
    var fileSize = getFileSize(outputPath);

    if (opts.json) {
      var jsonResult = {
        success: true,
        url: url,
        path: outputPath,
        size: fileSize,
        sizeHuman: formatBytes(fileSize)
      };
      if (opts.session) jsonResult.session = opts.session;
      console.log(JSON.stringify(jsonResult, null, 2));
    } else {
      console.log('PDF saved: ' + outputPath);
      console.log('  URL: ' + url);
      console.log('  Size: ' + formatBytes(fileSize));
      if (opts['paper-format']) console.log('  Paper: ' + opts['paper-format']);
      if (opts.session) console.log('  Session: ' + opts.session);
    }
  } else {
    throw new Error('PDF generation failed - output file not created. Stderr: ' + (result.stderr || 'none'));
  }
}

// ===================================================================
// Command: codegen
// ===================================================================

function cmdCodegen(opts, url) {
  var pw = requirePlaywright();

  var cmd = pw.cmd + ' codegen';

  // Target language
  if (opts.target || opts.t) {
    cmd += ' --target ' + shellEscape(opts.target || opts.t);
  }

  // Output file
  if (opts.output || opts.o) {
    cmd += ' --output ' + shellEscape(resolvePath(opts.output || opts.o));
  }

  // Test ID attribute
  if (opts['test-id-attribute']) {
    cmd += ' --test-id-attribute ' + shellEscape(opts['test-id-attribute']);
  }

  cmd = appendCommonOpts(cmd, opts);

  if (url) {
    cmd += ' ' + shellEscape(url);
  }

  console.log('Starting Playwright codegen...');
  if (url) console.log('  URL: ' + url);
  if (opts.target || opts.t) console.log('  Target: ' + (opts.target || opts.t));
  if (opts.session) console.log('  Session: ' + opts.session);
  console.log('');
  console.log('A browser window will open. Interact with it to generate test code.');
  console.log('');

  var result = execCommand(cmd, { ignoreStderr: true });
  if (result.stdout) console.log(result.stdout);
}

// ===================================================================
// Command: open
// ===================================================================

function cmdOpen(opts, url) {
  var pw = requirePlaywright();

  var cmd = pw.cmd + ' open';
  cmd = appendCommonOpts(cmd, opts);

  if (url) {
    cmd += ' ' + shellEscape(url);
  }

  console.log('Opening browser...');
  if (url) console.log('  URL: ' + url);
  if (opts.browser || opts.b) console.log('  Browser: ' + (opts.browser || opts.b));
  if (opts.session) console.log('  Session: ' + opts.session);

  execCommand(cmd, { ignoreStderr: true });
}

// ===================================================================
// Command: login   (convenience wrapper around codegen --save-storage)
// ===================================================================

function cmdLogin(opts, url) {
  if (!url) {
    throw new Error('URL is required. Usage: playwright login <url> --session <name>');
  }

  var sessionName = opts.session || opts.s;
  if (!sessionName) {
    // Derive session name from URL hostname
    try {
      sessionName = url.replace(/^https?:\/\//, '')
        .replace(/^www\./, '')
        .replace(/[\/\?#:].*/g, '')
        .replace(/\./g, '-');
    } catch (e) {
      sessionName = 'default';
    }
  }

  var sessPath = resolveSessionPath(sessionName);
  ensureDir(path.dirname(sessPath));

  var pw = requirePlaywright();

  var cmd = pw.cmd + ' codegen';
  cmd += ' --save-storage ' + shellEscape(sessPath);

  // If session already exists, load it so the user starts logged in
  try {
    if (fs.existsSync(sessPath)) {
      cmd += ' --load-storage ' + shellEscape(sessPath);
      console.log('Loading existing session: ' + sessionName);
    }
  } catch (e) {}

  // Browser
  if (opts.browser || opts.b) {
    cmd += ' --browser ' + shellEscape(opts.browser || opts.b);
  }
  // Channel
  if (opts.channel) {
    cmd += ' --channel ' + shellEscape(opts.channel);
  }
  // Viewport
  if (opts.viewport) {
    cmd += ' --viewport-size ' + shellEscape(opts.viewport);
  }

  cmd += ' ' + shellEscape(url);

  console.log('');
  console.log('Login session: ' + sessionName);
  console.log('Session file:  ' + sessPath);
  console.log('');
  console.log('A browser will open. Log in to the site, then close the browser.');
  console.log('Your session (cookies + localStorage) will be saved automatically.');
  console.log('');
  console.log('After logging in, use the session with:');
  console.log('  playwright screenshot ' + url + ' --session ' + sessionName);
  console.log('  playwright pdf ' + url + ' --session ' + sessionName);
  console.log('  playwright open ' + url + ' --session ' + sessionName);
  console.log('');

  var result = execCommand(cmd, { ignoreStderr: true });

  // Check if session was saved
  try {
    if (fs.existsSync(sessPath) && getFileSize(sessPath) > 10) {
      console.log('');
      console.log('Session saved: ' + sessionName);
      console.log('  File: ' + sessPath);
      console.log('  Size: ' + formatBytes(getFileSize(sessPath)));
    } else {
      console.log('');
      console.log('Warning: Session file appears empty. You may need to try again.');
    }
  } catch (e) {}
}

// ===================================================================
// Command: sessions  (list / delete saved sessions)
// ===================================================================

function cmdSessions(opts, action, name) {
  if (action === 'delete' || action === 'rm' || action === 'remove') {
    if (!name) {
      throw new Error('Session name required. Usage: playwright sessions delete <name>');
    }
    var sessPath = resolveSessionPath(name);
    try {
      exec('rm -f "' + sessPath + '"');
      console.log('Deleted session: ' + name);
    } catch (e) {
      throw new Error('Failed to delete session: ' + e.message);
    }
    return;
  }

  // Default action: list
  var sessions = listSessions();

  if (opts.json) {
    console.log(JSON.stringify(sessions, null, 2));
    return;
  }

  if (sessions.length === 0) {
    console.log('No saved sessions.');
    console.log('');
    console.log('Create one with:');
    console.log('  playwright login https://linkedin.com --session linkedin');
    return;
  }

  console.log('Saved sessions (' + sessions.length + '):');
  console.log('');
  for (var i = 0; i < sessions.length; i++) {
    var s = sessions[i];
    console.log('  ' + s.name);
    console.log('    File:     ' + s.path);
    console.log('    Size:     ' + formatBytes(s.size));
    if (s.modified) console.log('    Modified: ' + s.modified);
    console.log('');
  }

  console.log('Usage:');
  console.log('  playwright screenshot <url> --session <name>');
  console.log('  playwright sessions delete <name>');
}

// ===================================================================
// Command: install
// ===================================================================

function cmdInstall(opts, browsers) {
  var pw = requirePlaywright();

  var cmd = pw.cmd + ' install';

  if (opts['with-deps']) {
    cmd += ' --with-deps';
  }
  if (opts.force) {
    cmd += ' --force';
  }

  if (browsers && browsers.length > 0) {
    for (var i = 0; i < browsers.length; i++) {
      cmd += ' ' + shellEscape(browsers[i]);
    }
    console.log('Installing browsers: ' + browsers.join(', '));
  } else {
    console.log('Installing all browsers...');
  }

  console.log('This may take a few minutes.');
  console.log('');

  var result = execCommand(cmd, { ignoreStderr: true });
  if (result.stdout) console.log(result.stdout);
  if (result.stderr) console.log(result.stderr);

  console.log('');
  console.log('Browser installation complete.');
}

// ===================================================================
// Command: install-deps
// ===================================================================

function cmdInstallDeps(opts, browsers) {
  var pw = requirePlaywright();

  var cmd = pw.cmd + ' install-deps';

  if (browsers && browsers.length > 0) {
    for (var i = 0; i < browsers.length; i++) {
      cmd += ' ' + shellEscape(browsers[i]);
    }
  }

  console.log('Installing system dependencies for browsers...');
  console.log('This may require sudo permissions.');
  console.log('');

  var result = execCommand(cmd, { ignoreStderr: true });
  if (result.stdout) console.log(result.stdout);
  if (result.stderr) console.log(result.stderr);
}

// ===================================================================
// Command: test
// ===================================================================

function cmdTest(opts, testFilter) {
  var pw = requirePlaywright();

  var cmd = pw.cmd + ' test';

  if (opts.config || opts.c) {
    cmd += ' --config ' + shellEscape(resolvePath(opts.config || opts.c));
  }
  if (opts.project) {
    cmd += ' --project ' + shellEscape(opts.project);
  }
  if (opts.workers) {
    cmd += ' --workers ' + shellEscape(opts.workers);
  }
  if (opts.reporter) {
    cmd += ' --reporter ' + shellEscape(opts.reporter);
  }
  if (opts.headed) {
    cmd += ' --headed';
  }
  if (opts.ui) {
    cmd += ' --ui';
  }
  if (opts.debug) {
    cmd += ' --debug';
  }
  if (opts.grep || opts.g) {
    cmd += ' --grep ' + shellEscape(opts.grep || opts.g);
  }
  if (opts.retries) {
    cmd += ' --retries ' + shellEscape(opts.retries);
  }
  if (opts.timeout) {
    cmd += ' --timeout ' + shellEscape(opts.timeout);
  }
  if (opts.output) {
    cmd += ' --output ' + shellEscape(resolvePath(opts.output));
  }
  if (opts['update-snapshots']) {
    cmd += ' --update-snapshots';
  }

  if (testFilter && testFilter.length > 0) {
    for (var i = 0; i < testFilter.length; i++) {
      cmd += ' ' + shellEscape(testFilter[i]);
    }
  }

  console.log('Running Playwright tests...');
  console.log('');

  var result = execCommand(cmd, { ignoreStderr: true });
  if (result.stdout) console.log(result.stdout);
  if (result.stderr) console.log(result.stderr);
}

// ===================================================================
// Command: show-report
// ===================================================================

function cmdShowReport(opts, reportPath) {
  var pw = requirePlaywright();
  var cmd = pw.cmd + ' show-report';
  if (reportPath) cmd += ' ' + shellEscape(resolvePath(reportPath));
  console.log('Opening HTML test report...');
  execCommand(cmd, { ignoreStderr: true });
}

// ===================================================================
// Command: show-trace
// ===================================================================

function cmdShowTrace(opts, tracePath) {
  var pw = requirePlaywright();
  var cmd = pw.cmd + ' show-trace';
  if (tracePath) cmd += ' ' + shellEscape(resolvePath(tracePath));
  console.log('Opening trace viewer...');
  execCommand(cmd, { ignoreStderr: true });
}

// ===================================================================
// Command: clear-cache
// ===================================================================

function cmdClearCache(opts) {
  var pw = requirePlaywright();
  var cmd = pw.cmd + ' clear-cache';
  var result = execCommand(cmd, { ignoreStderr: true });

  if (opts.json) {
    console.log(JSON.stringify({ success: true, message: 'Cache cleared' }, null, 2));
  } else {
    console.log('Playwright cache cleared.');
    if (result.stdout) console.log(result.stdout);
  }
}

// ===================================================================
// Command: uninstall
// ===================================================================

function cmdUninstall(opts) {
  var pw = requirePlaywright();
  var cmd = pw.cmd + ' uninstall';
  if (opts.all) cmd += ' --all';

  console.log('Uninstalling Playwright browsers...');
  var result = execCommand(cmd, { ignoreStderr: true });
  if (result.stdout) console.log(result.stdout);
  if (result.stderr) console.log(result.stderr);
  console.log('');
  console.log('Browser uninstallation complete.');
}

// ===================================================================
// Help
// ===================================================================

function printHelp() {
  console.log('');
  console.log('Playwright CLI - Browser Automation for OpenPAVE');
  console.log('');
  console.log('USAGE:');
  console.log('  playwright <command> [options]');
  console.log('');
  console.log('COMMANDS:');
  console.log('  screenshot <url> [file]    Capture a page screenshot');
  console.log('  pdf <url> [file]           Save a page as PDF');
  console.log('  login <url>                Log in to a site and save session');
  console.log('  sessions [delete <name>]   List or delete saved sessions');
  console.log('  codegen [url]              Generate test code interactively');
  console.log('  open [url]                 Open a page in a browser');
  console.log('  test [filter...]           Run Playwright tests');
  console.log('  install [browser...]       Install browsers');
  console.log('  install-deps [browser...]  Install system dependencies');
  console.log('  uninstall                  Remove installed browsers');
  console.log('  show-report [path]         Open HTML test report');
  console.log('  show-trace [path]          Open trace viewer');
  console.log('  clear-cache                Clear build and test caches');
  console.log('  version                    Show Playwright version');
  console.log('');
  console.log('SESSION OPTIONS (screenshot, pdf, codegen, open, login):');
  console.log('  --session <name>           Use a named session (saved in ~/.pave/playwright/sessions/)');
  console.log('  --load-storage <file>      Load auth state from file');
  console.log('  --save-storage <file>      Save auth state to file');
  console.log('');
  console.log('SCREENSHOT OPTIONS:');
  console.log('  -b, --browser <name>       Browser: chromium, firefox, webkit');
  console.log('  --channel <channel>        Chrome channel: chrome, chrome-beta, msedge-dev');
  console.log('  --viewport <WxH>           Viewport size (e.g. 1280x720)');
  console.log('  -d, --device <name>        Emulate device (e.g. "iPhone 13")');
  console.log('  --color-scheme <scheme>    Color scheme: light, dark');
  console.log('  --full-page                Capture full scrollable page');
  console.log('  --wait-for-selector <sel>  Wait for selector before capture');
  console.log('  --wait-for-timeout <ms>    Wait for timeout before capture');
  console.log('  --timeout <ms>             Navigation timeout');
  console.log('  --ignore-https-errors      Ignore HTTPS certificate errors');
  console.log('  --lang <locale>            Language/locale (e.g. en-GB)');
  console.log('  --timezone <tz>            Timezone (e.g. Asia/Hong_Kong)');
  console.log('  --geolocation <lat,lng>    Geolocation coordinates');
  console.log('  --user-agent <string>      Custom user agent');
  console.log('  --proxy-server <proxy>     Proxy server (e.g. http://proxy:3128)');
  console.log('  --user-data-dir <dir>      Persistent browser profile directory');
  console.log('  --save-har <file>          Save HAR file of network activity');
  console.log('');
  console.log('PDF OPTIONS:');
  console.log('  --paper-format <format>    Paper: Letter, Legal, A0-A6, Tabloid, Ledger');
  console.log('  (also supports all screenshot options above)');
  console.log('');
  console.log('LOGIN OPTIONS:');
  console.log('  --session <name>           Session name (default: derived from URL)');
  console.log('  -b, --browser <name>       Browser to use');
  console.log('  --channel <channel>        Chrome channel');
  console.log('  --viewport <WxH>           Viewport size');
  console.log('');
  console.log('CODEGEN OPTIONS:');
  console.log('  -t, --target <lang>        Language: javascript, playwright-test, python,');
  console.log('                             python-async, python-pytest, csharp, java');
  console.log('  -o, --output <file>        Save generated code to file');
  console.log('  --test-id-attribute <attr>  Custom test ID attribute');
  console.log('  (also supports all session and browser options)');
  console.log('');
  console.log('TEST OPTIONS:');
  console.log('  -c, --config <file>        Config file path');
  console.log('  --project <name>           Run specific project');
  console.log('  --workers <count>          Parallel workers');
  console.log('  --reporter <name>          Test reporter');
  console.log('  --headed                   Run in headed mode');
  console.log('  --ui                       Open UI mode');
  console.log('  --debug                    Debug mode');
  console.log('  -g, --grep <pattern>       Filter tests by title');
  console.log('  --retries <n>              Retry failed tests');
  console.log('  --timeout <ms>             Test timeout');
  console.log('  --output <dir>             Output directory');
  console.log('  --update-snapshots         Update reference snapshots');
  console.log('');
  console.log('INSTALL OPTIONS:');
  console.log('  --with-deps                Install system dependencies too');
  console.log('  --force                    Force reinstallation');
  console.log('');
  console.log('GENERAL OPTIONS:');
  console.log('  --json                     Output as JSON');
  console.log('');
  console.log('SESSION WORKFLOW:');
  console.log('  # Step 1: Log in to LinkedIn (browser opens, you log in, close it)');
  console.log('  playwright login https://linkedin.com');
  console.log('');
  console.log('  # Step 2: Take authenticated screenshots');
  console.log('  playwright screenshot https://linkedin.com/feed --session linkedin');
  console.log('');
  console.log('  # Step 3: List saved sessions');
  console.log('  playwright sessions');
  console.log('');
  console.log('  # Step 4: Delete a session');
  console.log('  playwright sessions delete linkedin');
  console.log('');
  console.log('EXAMPLES:');
  console.log('  playwright screenshot https://example.com');
  console.log('  playwright screenshot https://example.com tmp/example.png --full-page');
  console.log('  playwright screenshot https://linkedin.com/in/someone --session linkedin');
  console.log('  playwright pdf https://example.com tmp/page.pdf --paper-format A4');
  console.log('  playwright login https://github.com --session github');
  console.log('  playwright codegen https://example.com --target python');
  console.log('  playwright open https://example.com --session linkedin');
  console.log('  playwright install chromium');
  console.log('');
}

// ===================================================================
// Main
// ===================================================================

function main() {
  var parsed = parseArgs();

  if (!parsed.command || parsed.command === 'help' || parsed.options.help || parsed.options.h) {
    printHelp();
    return;
  }

  switch (parsed.command) {
    case 'version':
      cmdVersion(parsed.options);
      break;

    case 'screenshot':
      cmdScreenshot(parsed.options, parsed.positional[0], parsed.positional[1]);
      break;

    case 'pdf':
      cmdPdf(parsed.options, parsed.positional[0], parsed.positional[1]);
      break;

    case 'login':
      cmdLogin(parsed.options, parsed.positional[0]);
      break;

    case 'sessions':
      cmdSessions(parsed.options, parsed.positional[0], parsed.positional[1]);
      break;

    case 'codegen':
      cmdCodegen(parsed.options, parsed.positional[0]);
      break;

    case 'open':
      cmdOpen(parsed.options, parsed.positional[0]);
      break;

    case 'install':
      cmdInstall(parsed.options, parsed.positional);
      break;

    case 'install-deps':
      cmdInstallDeps(parsed.options, parsed.positional);
      break;

    case 'test':
      cmdTest(parsed.options, parsed.positional);
      break;

    case 'show-report':
      cmdShowReport(parsed.options, parsed.positional[0]);
      break;

    case 'show-trace':
      cmdShowTrace(parsed.options, parsed.positional[0]);
      break;

    case 'clear-cache':
      cmdClearCache(parsed.options);
      break;

    case 'uninstall':
      cmdUninstall(parsed.options);
      break;

    default:
      console.error('Unknown command: ' + parsed.command);
      console.error('Run "playwright help" for usage information.');
      process.exit(1);
  }
}

try {
  main();
} catch (err) {
  console.error('Error: ' + err.message);
  if (process.env.DEBUG) {
    console.error('Stack:', err.stack);
  }
  process.exit(1);
}
