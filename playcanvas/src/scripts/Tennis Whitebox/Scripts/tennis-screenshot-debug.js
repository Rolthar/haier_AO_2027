var TennisScreenshotDebug = pc.createScript('tennisScreenshotDebug');

TennisScreenshotDebug.prototype.initialize = function () {
    const keydown = this.onScreenshotKey.bind(this);
    window.addEventListener('keydown', keydown);
    this.once('destroy', () => {
        window.removeEventListener('keydown', keydown);
        this.cancelCapture?.();
    });
};

TennisScreenshotDebug.prototype.onScreenshotKey = function (event) {
    if (!this.enabled || event.key !== '0' || event.repeat || event.ctrlKey ||
        event.metaKey || event.altKey || event.defaultPrevented || this.copying) return;
    if (event.target?.closest?.('input, textarea, select, [contenteditable]')) return;

    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
        console.warn('Screenshot clipboard access is unavailable in this browser context.');
        return;
    }

    this.copying = true;
    // Request clipboard access inside the key gesture, then supply the PNG
    // from postrender while WebGL still has the completed frame available.
    const png = new Promise((resolve, reject) => {
        const finish = () => {
            clearTimeout(timeout);
            this.app.off('postrender', capture);
            this.cancelCapture = null;
        };
        const capture = () => {
            finish();
            try {
                this.captureFrame().toBlob(blob => {
                    if (blob) resolve(blob);
                    else reject(new Error('Could not encode the screenshot.'));
                }, 'image/png');
            } catch (error) {
                reject(error);
            }
        };
        this.cancelCapture = () => {
            finish();
            reject(new Error('Screenshot capture canceled.'));
        };
        const timeout = setTimeout(this.cancelCapture, 1500);
        this.app.once('postrender', capture);
        this.app.renderNextFrame = true;
    });

    // The browser can reject clipboard permission before it consumes the PNG.
    png.catch(() => {});
    try {
        navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
            .then(() => console.info('Game screenshot copied to clipboard.'))
            .catch(error => {
                this.cancelCapture?.();
                console.warn('Could not copy the game screenshot.', error);
            })
            .finally(() => { this.copying = false; });
    } catch (error) {
        this.cancelCapture?.();
        this.copying = false;
        console.warn('Could not copy the game screenshot.', error);
    }
};

TennisScreenshotDebug.prototype.captureFrame = function () {
    const view = this.app.graphicsDevice.canvas;
    const screenshot = document.createElement('canvas');
    screenshot.width = view.width;
    screenshot.height = view.height;
    const context = screenshot.getContext('2d');
    context.drawImage(view, 0, 0);

    // Native UI is in the game canvas. The pointer trail is a DOM overlay.
    const trail = this.entity.script.tennisGameManager?.trailCanvas;
    if (trail?.width && trail.height) {
        const gameRect = view.getBoundingClientRect();
        const trailRect = trail.getBoundingClientRect();
        if (gameRect.width && gameRect.height) {
            const xScale = view.width / gameRect.width;
            const yScale = view.height / gameRect.height;
            context.drawImage(trail,
                (trailRect.left - gameRect.left) * xScale,
                (trailRect.top - gameRect.top) * yScale,
                trailRect.width * xScale, trailRect.height * yScale);
        }
    }
    return screenshot;
};
