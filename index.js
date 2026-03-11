#!/usr/bin/env node
/**
 * Playwright CLI Skill for OpenPAVE
 * 
 * Wraps Playwright CLI to provide browser automation capabilities:
 * - Take screenshots of web pages
 * - Generate PDFs from web pages
 * - Generate test code via codegen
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
      // Some commands write to stderr normally (e.g. progress info)
      // Only throw if we don't explicitly ignore stderr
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
    // macOS stat format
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
  // Try npx playwright first
  try {
    var version = exec('npx playwright --version 2>/dev/null').trim();
    if (version) {
      return { cmd: 'npx playwright', version: version };
    }
  } catch (e) {}

  // Try global playwright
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
  // Wrap in single quotes, escaping existing single quotes
  return "'" + str.replace(/'/g, "'\\''") + "'";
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
    // Generate from URL hostname
    try {
      var hostname = url.replace(/^https?:\/\//, '').replace(/[\/\?#:].*/g, '');
      filename = 'tmp/screenshot-' + hostname + '-' + Date.now() + '.png';
    } catch (e) {
      filename = 'tmp/screenshot-' + Date.now() + '.png';
    }
  }

  // Resolve output path
  var outputPath = resolvePath(filename);
  ensureDir(path.dirname(outputPath));

  // Build command
  var cmd = pw.cmd + ' screenshot';

  // Browser option
  if (opts.browser || opts.b) {
    cmd += ' --browser ' + shellEscape(opts.browser || opts.b);
  }

  // Viewport
  if (opts.viewport) {
    cmd += ' --viewport-size ' + shellEscape(opts.viewport);
  }

  // Device emulation
  if (opts.device || opts.d) {
    cmd += ' --device ' + shellEscape(opts.device || opts.d);
  }

  // Color scheme
  if (opts['color-scheme']) {
    cmd += ' --color-scheme ' + shellEscape(opts['color-scheme']);
  }

  // Full page screenshot
  if (opts['full-page'] || opts.full) {
    cmd += ' --full-page';
  }

  // Wait for selector
  if (opts['wait-for-selector']) {
    cmd += ' --wait-for-selector ' + shellEscape(opts['wait-for-selector']);
  }

  // Wait for timeout
  if (opts['wait-for-timeout']) {
    cmd += ' --wait-for-timeout ' + shellEscape(opts['wait-for-timeout']);
  }

  // Timeout
  if (opts.timeout) {
    cmd += ' --timeout ' + shellEscape(opts.timeout);
  }

  cmd += ' ' + shellEscape(url) + ' ' + shellEscape(outputPath);

  // Execute
  var result = execCommand(cmd, { ignoreStderr: true });

  // Check if file was created
  if (fs.existsSync(outputPath)) {
    var fileSize = getFileSize(outputPath);

    if (opts.json) {
      console.log(JSON.stringify({
        success: true,
        url: url,
        path: outputPath,
        size: fileSize,
        sizeHuman: formatBytes(fileSize)
      }, null, 2));
    } else {
      console.log('Screenshot saved: ' + outputPath);
      console.log('  URL: ' + url);
      console.log('  Size: ' + formatBytes(fileSize));
      if (opts.browser || opts.b) {
        console.log('  Browser: ' + (opts.browser || opts.b));
      }
      if (opts.device || opts.d) {
        console.log('  Device: ' + (opts.device || opts.d));
      }
      if (opts['full-page'] || opts.full) {
        console.log('  Full page: yes');
      }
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

  // Default output filename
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

  // Build command - PDF only works with Chromium
  var cmd = pw.cmd + ' pdf';

  // Wait for selector
  if (opts['wait-for-selector']) {
    cmd += ' --wait-for-selector ' + shellEscape(opts['wait-for-selector']);
  }

  // Wait for timeout
  if (opts['wait-for-timeout']) {
    cmd += ' --wait-for-timeout ' + shellEscape(opts['wait-for-timeout']);
  }

  // Timeout
  if (opts.timeout) {
    cmd += ' --timeout ' + shellEscape(opts.timeout);
  }

  cmd += ' ' + shellEscape(url) + ' ' + shellEscape(outputPath);

  var result = execCommand(cmd, { ignoreStderr: true });

  if (fs.existsSync(outputPath)) {
    var fileSize = getFileSize(outputPath);

    if (opts.json) {
      console.log(JSON.stringify({
        success: true,
        url: url,
        path: outputPath,
        size: fileSize,
        sizeHuman: formatBytes(fileSize)
      }, null, 2));
    } else {
      console.log('PDF saved: ' + outputPath);
      console.log('  URL: ' + url);
      console.log('  Size: ' + formatBytes(fileSize));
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

  // Browser
  if (opts.browser || opts.b) {
    cmd += ' --browser ' + shellEscape(opts.browser || opts.b);
  }

  // Device
  if (opts.device || opts.d) {
    cmd += ' --device ' + shellEscape(opts.device || opts.d);
  }

  // Color scheme
  if (opts['color-scheme']) {
    cmd += ' --color-scheme ' + shellEscape(opts['color-scheme']);
  }

  // Viewport
  if (opts.viewport) {
    cmd += ' --viewport-size ' + shellEscape(opts.viewport);
  }

  // Load/save storage state
  if (opts['load-storage']) {
    cmd += ' --load-storage ' + shellEscape(resolvePath(opts['load-storage']));
  }
  if (opts['save-storage']) {
    cmd += ' --save-storage ' + shellEscape(resolvePath(opts['save-storage']));
  }

  if (url) {
    cmd += ' ' + shellEscape(url);
  }

  console.log('Starting Playwright codegen...');
  if (url) {
    console.log('  URL: ' + url);
  }
  if (opts.target || opts.t) {
    console.log('  Target: ' + (opts.target || opts.t));
  }
  console.log('');
  console.log('A browser window will open. Interact with it to generate test code.');
  console.log('');

  var result = execCommand(cmd, { ignoreStderr: true });

  if (result.stdout) {
    console.log(result.stdout);
  }
}

// ===================================================================
// Command: open
// ===================================================================

function cmdOpen(opts, url) {
  var pw = requirePlaywright();

  var cmd = pw.cmd + ' open';

  if (opts.browser || opts.b) {
    cmd += ' --browser ' + shellEscape(opts.browser || opts.b);
  }

  if (opts.device || opts.d) {
    cmd += ' --device ' + shellEscape(opts.device || opts.d);
  }

  if (opts['color-scheme']) {
    cmd += ' --color-scheme ' + shellEscape(opts['color-scheme']);
  }

  if (opts.viewport) {
    cmd += ' --viewport-size ' + shellEscape(opts.viewport);
  }

  if (url) {
    cmd += ' ' + shellEscape(url);
  }

  console.log('Opening browser...');
  if (url) console.log('  URL: ' + url);
  if (opts.browser || opts.b) console.log('  Browser: ' + (opts.browser || opts.b));

  execCommand(cmd, { ignoreStderr: true });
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

  // Specific browsers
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

  if (result.stdout) {
    console.log(result.stdout);
  }
  if (result.stderr) {
    // Playwright install often writes progress to stderr
    console.log(result.stderr);
  }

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

  // Config file
  if (opts.config || opts.c) {
    cmd += ' --config ' + shellEscape(resolvePath(opts.config || opts.c));
  }

  // Project
  if (opts.project) {
    cmd += ' --project ' + shellEscape(opts.project);
  }

  // Workers
  if (opts.workers) {
    cmd += ' --workers ' + shellEscape(opts.workers);
  }

  // Reporter
  if (opts.reporter) {
    cmd += ' --reporter ' + shellEscape(opts.reporter);
  }

  // Headed mode
  if (opts.headed) {
    cmd += ' --headed';
  }

  // UI mode
  if (opts.ui) {
    cmd += ' --ui';
  }

  // Debug mode
  if (opts.debug) {
    cmd += ' --debug';
  }

  // Grep pattern
  if (opts.grep || opts.g) {
    cmd += ' --grep ' + shellEscape(opts.grep || opts.g);
  }

  // Retries
  if (opts.retries) {
    cmd += ' --retries ' + shellEscape(opts.retries);
  }

  // Timeout
  if (opts.timeout) {
    cmd += ' --timeout ' + shellEscape(opts.timeout);
  }

  // Output dir
  if (opts.output) {
    cmd += ' --output ' + shellEscape(resolvePath(opts.output));
  }

  // Update snapshots
  if (opts['update-snapshots']) {
    cmd += ' --update-snapshots';
  }

  // Test filter (file path or pattern)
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

  if (reportPath) {
    cmd += ' ' + shellEscape(resolvePath(reportPath));
  }

  console.log('Opening HTML test report...');

  execCommand(cmd, { ignoreStderr: true });
}

// ===================================================================
// Command: show-trace
// ===================================================================

function cmdShowTrace(opts, tracePath) {
  var pw = requirePlaywright();

  var cmd = pw.cmd + ' show-trace';

  if (tracePath) {
    cmd += ' ' + shellEscape(resolvePath(tracePath));
  }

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

  if (opts.all) {
    cmd += ' --all';
  }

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
  console.log('SCREENSHOT OPTIONS:');
  console.log('  -b, --browser <name>       Browser: chromium, firefox, webkit');
  console.log('  --viewport <WxH>           Viewport size (e.g. 1280x720)');
  console.log('  -d, --device <name>        Emulate device (e.g. "iPhone 13")');
  console.log('  --color-scheme <scheme>    Color scheme: light, dark');
  console.log('  --full-page                Capture full scrollable page');
  console.log('  --wait-for-selector <sel>  Wait for selector before capture');
  console.log('  --wait-for-timeout <ms>    Wait for timeout before capture');
  console.log('  --timeout <ms>             Navigation timeout');
  console.log('');
  console.log('PDF OPTIONS:');
  console.log('  --wait-for-selector <sel>  Wait for selector before capture');
  console.log('  --wait-for-timeout <ms>    Wait for timeout before capture');
  console.log('  --timeout <ms>             Navigation timeout');
  console.log('');
  console.log('CODEGEN OPTIONS:');
  console.log('  -t, --target <lang>        Language: javascript, python, csharp, java');
  console.log('  -o, --output <file>        Save generated code to file');
  console.log('  -b, --browser <name>       Browser to use');
  console.log('  -d, --device <name>        Emulate device');
  console.log('  --color-scheme <scheme>    Color scheme: light, dark');
  console.log('  --viewport <WxH>           Viewport size');
  console.log('  --load-storage <file>      Load auth state from file');
  console.log('  --save-storage <file>      Save auth state to file');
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
  console.log('  --summary                  Human-readable output');
  console.log('');
  console.log('BROWSERS:');
  console.log('  chromium                   Chromium (default)');
  console.log('  firefox                    Firefox');
  console.log('  webkit                     WebKit (Safari engine)');
  console.log('  chrome                     Google Chrome (branded)');
  console.log('  msedge                     Microsoft Edge (branded)');
  console.log('');
  console.log('EXAMPLES:');
  console.log('  playwright screenshot https://example.com');
  console.log('  playwright screenshot https://example.com tmp/example.png');
  console.log('  playwright screenshot https://example.com --full-page --device "iPhone 13"');
  console.log('  playwright pdf https://example.com tmp/page.pdf');
  console.log('  playwright codegen https://example.com --target python');
  console.log('  playwright test --headed --project chromium');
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
