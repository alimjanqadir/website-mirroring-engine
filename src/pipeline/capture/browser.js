import { BrowserEnginePort } from '../../ports/browser.js';
import { serializeCaptureLog, writeCaptureLog } from '../capture-log.js';

/**
 * Browser capture stage.
 *
 * Delegates the actual capture to the injected {@link BrowserEnginePort} and,
 * optionally, records the result as a capture log so the same build can be replayed
 * without a browser.
 */
export async function captureSite({
  browser,
  inputUrl,
  origin,
  rules,
  concurrency = 4,
  log = () => {},
  chromiumExecutable,
  cacheDir,
  captureLogPath,
}) {
  BrowserEnginePort.assert(browser);
  const capture = await browser.capture({
    inputUrl,
    origin,
    rules,
    concurrency,
    log,
    chromiumExecutable,
    cacheDir,
  });
  capture.inputUrl = inputUrl;
  capture.origin = origin;
  if (captureLogPath) {
    await writeCaptureLog(captureLogPath, serializeCaptureLog(capture, { inputUrl, origin }));
  }
  return capture;
}
