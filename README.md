# openpave-playwright

Browser automation skill for OpenPAVE - take screenshots, generate PDFs, record test code, and run end-to-end tests using [Playwright](https://playwright.dev).

## Installation

```bash
# Install the skill
pave install ~/pave-apps/openpave-playwright

# Install Playwright and browsers (if not already)
npm install -g playwright
npx playwright install
```

## Prerequisites

- **Playwright**: `npm install -g playwright` or available via `npx`
- **Browsers**: Run `npx playwright install` to install Chromium, Firefox, and WebKit
- **System deps** (Linux): Run `npx playwright install-deps` for missing libraries

## Usage

### Screenshots

```bash
# Basic screenshot
playwright screenshot https://example.com

# Save to specific file
playwright screenshot https://example.com tmp/example.png

# Full-page screenshot
playwright screenshot https://example.com --full-page

# Mobile device emulation
playwright screenshot https://example.com --device "iPhone 13"

# Specific browser
playwright screenshot https://example.com --browser firefox

# Custom viewport
playwright screenshot https://example.com --viewport 1920x1080

# Dark mode
playwright screenshot https://example.com --color-scheme dark

# Wait for content to load
playwright screenshot https://example.com --wait-for-selector ".main-content"
playwright screenshot https://example.com --wait-for-timeout 3000
```

### PDF Generation

```bash
# Generate PDF (uses Chromium)
playwright pdf https://example.com

# Save to specific file
playwright pdf https://example.com tmp/page.pdf

# Wait for dynamic content
playwright pdf https://example.com --wait-for-timeout 2000
```

### Code Generation

```bash
# Open codegen UI - interact with browser to generate test code
playwright codegen https://example.com

# Generate Python code
playwright codegen https://example.com --target python

# Generate C# code
playwright codegen https://example.com --target csharp

# Save generated code to file
playwright codegen https://example.com --output tmp/test.spec.js

# With device emulation
playwright codegen https://example.com --device "iPad Pro"

# Save/load authentication state
playwright codegen https://example.com --save-storage tmp/auth.json
playwright codegen https://example.com --load-storage tmp/auth.json
```

### Browser Management

```bash
# Open a URL in a browser
playwright open https://example.com
playwright open https://example.com --browser firefox

# Install all browsers
playwright install

# Install specific browser
playwright install chromium
playwright install firefox
playwright install webkit

# Install with system dependencies
playwright install --with-deps

# Install system dependencies only
playwright install-deps

# Remove browsers
playwright uninstall
playwright uninstall --all
```

### Testing

```bash
# Run all tests
playwright test

# Run specific test file
playwright test tests/login.spec.js

# Run in headed mode (see the browser)
playwright test --headed

# Run specific project
playwright test --project chromium

# Filter tests by name
playwright test --grep "login"

# Debug mode
playwright test --debug

# UI mode
playwright test --ui

# Custom config
playwright test --config playwright.config.js

# Set retries and timeout
playwright test --retries 2 --timeout 30000

# Update snapshots
playwright test --update-snapshots
```

### Reports & Traces

```bash
# Show HTML test report
playwright show-report

# Show specific report
playwright show-report tmp/playwright-report

# Open trace viewer
playwright show-trace tmp/trace.zip
```

### Utilities

```bash
# Show version
playwright version

# Clear caches
playwright clear-cache
```

## Commands

| Command | Description |
|---------|-------------|
| `screenshot <url> [file]` | Capture page screenshot (PNG) |
| `pdf <url> [file]` | Save page as PDF |
| `codegen [url]` | Generate test code interactively |
| `open [url]` | Open page in browser |
| `test [filter...]` | Run Playwright tests |
| `install [browser...]` | Install browsers |
| `install-deps [browser...]` | Install system dependencies |
| `uninstall` | Remove installed browsers |
| `show-report [path]` | Open HTML test report |
| `show-trace [path]` | Open trace viewer |
| `clear-cache` | Clear build and test caches |
| `version` | Show Playwright version |

## Browsers

| Browser | Name | Description |
|---------|------|-------------|
| Chromium | `chromium` | Default browser |
| Firefox | `firefox` | Mozilla Firefox |
| WebKit | `webkit` | Safari rendering engine |
| Chrome | `chrome` | Google Chrome (branded) |
| Edge | `msedge` | Microsoft Edge (branded) |

## Output

Screenshots and PDFs are saved to `tmp/` by default if no output path is specified. Use `--json` for machine-readable output:

```json
{
  "success": true,
  "url": "https://example.com",
  "path": "tmp/screenshot-example.com-1234567890.png",
  "size": 45678,
  "sizeHuman": "44.6 KB"
}
```

## Device Emulation

Playwright supports emulating many devices. Popular options:

- `"iPhone 13"`, `"iPhone 13 Pro Max"`
- `"iPad Pro"`, `"iPad Mini"`
- `"Pixel 5"`, `"Galaxy S9+"`
- `"Desktop Chrome"`, `"Desktop Firefox"`, `"Desktop Safari"`

## Notes

- **PDF generation** only works with Chromium (this is a Playwright limitation)
- **codegen** opens an interactive browser window; it requires a display
- **Screenshots** default to PNG format
- Output files go to `tmp/` directory by default (PAVE convention)
- All commands pass through to the Playwright CLI; see [Playwright docs](https://playwright.dev/docs/cli) for full details

## License

MIT
