var MapWaist = pc.createScript('mapWaist');
MapWaist.attributes.add('from',{type:'entity'});
MapWaist.attributes.add('toMin',{type:'number', default:-50});
MapWaist.attributes.add('toMax',{type:'number', default:80});

MapWaist.prototype.initialize = function () {
    this.fromEuler = this.from.getLocalEulerAngles().clone();
    this.mappedRot = this.fromEuler.y;
    this.up = true;
    this.timer = 0;

    if (this.app.mouse) {
        this.app.mouse.on(pc.EVENT_MOUSEMOVE, this.onMove, this);
    }
    if (this.app.touch) {
        this.app.touch.on(pc.EVENT_TOUCHMOVE, this.onMove, this);
        this.app.touch.on(pc.EVENT_TOUCHEND, this.onUp, this);
        this.app.touch.on(pc.EVENT_TOUCHCANCEL, this.onUp, this);
    }

    this.once('destroy', function () {
        this.app.mouse?.off(pc.EVENT_MOUSEMOVE, this.onMove, this);
        this.app.touch?.off(pc.EVENT_TOUCHMOVE, this.onMove, this);
        this.app.touch?.off(pc.EVENT_TOUCHEND, this.onUp, this);
        this.app.touch?.off(pc.EVENT_TOUCHCANCEL, this.onUp, this);
    }, this);
};

MapWaist.prototype.onMove = function (event) {
    const screenX = event.touches ? event.touches[0]?.x : event.x;
    const width = this.app.graphicsDevice.canvas.clientWidth;
    if (!Number.isFinite(screenX) || width <= 0) return;

    const turn = pc.math.lerp(this.toMin, this.toMax, screenX / width);
    this.mappedRot = this.fromEuler.y + turn;
    this.up = false;
    this.from.setLocalEulerAngles(this.fromEuler.x, this.mappedRot, this.fromEuler.z);
};

MapWaist.prototype.onUp = function () {
    this.timer = 0;
    this.up = true;
};

MapWaist.prototype.update = function (dt) {
    if (!this.up) return;

    this.timer += dt;
    const blend = pc.math.smoothstep(0, 1, this.timer);
    const yaw = pc.math.lerp(this.mappedRot, this.fromEuler.y, blend);
    this.from.setLocalEulerAngles(this.fromEuler.x, yaw, this.fromEuler.z);
};
