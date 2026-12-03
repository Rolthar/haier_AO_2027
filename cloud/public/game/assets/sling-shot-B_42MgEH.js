var SlingShot = pc.createScript('slingShot');

SlingShot.attributes.add('externalInput', {
    type: 'boolean',
    default: false,
    description: 'Drive the gesture methods from another input surface.'
});

SlingShot.attributes.add('SlingshotV2_Tween', { 
    type: 'entity',
});

SlingShot.attributes.add('dragMin', {
    type: 'entity'
});

SlingShot.attributes.add('dragMax', {
    type: 'entity'
});

SlingShot.attributes.add('slingshotMaxDragDist', {
    type: 'number',
    default: 0.4
});

SlingShot.attributes.add('slingshotReleaseDuration', {
    type: 'number',
    default: 0.2
});

SlingShot.attributes.add('SlingshotYRotator', {
    type: 'entity',
});

SlingShot.attributes.add('Slingshot', {
    type: 'entity',
});

// initialize code called once per entity
SlingShot.prototype.initialize = function() {

    this._slingshotEnabled = true;
    this.slingshotReleased = false;
    this.slingshotReleasedElapsed = 0;
    this.updateSlingshotAnimation(0);
    this.slingshotPower = 0;
    this.slingshotDragGesture = null;
    this.slingshotDragFromBall = new pc.Vec2(0, 0);
    this.Slingshot.enabled = false;
    
    this.startPos = new pc.Vec2(0, 0.06);
    this.maxPos = new pc.Vec2(0, 0.36);
    
    if (!this.externalInput) {
        Input.init();
        Input.onGestureStart = this.dragGestureStart.bind(this);
        Input.onGestureMove = this.dragGestureMove.bind(this);
        Input.onGestureFinish = this.dragGestureFinish.bind(this);
    }

    //events
    this.app.on('gm:gameOver', this.disableSlingShot, this);
};


// update code called every frame
SlingShot.prototype.update = function(dt) 
{
    this.slingshotUpdate(dt);
};

SlingShot.prototype.disableSlingShot = function()
{
    this._slingshotEnabled = false;
    this.Slingshot.enabled = false;
};

SlingShot.prototype.dragGestureStart = function(gesture) 
{
    if (!this._slingshotEnabled)
        return;
    // if(this.slingshotReleased)
    //     return;
    //console.log("drag gesture start");
    this.Slingshot.enabled = true;
    this.app.fire("ss:slingPull");
};

SlingShot.prototype.dragGestureMove = function(gesture) {
    if (!this._slingshotEnabled)
        return;
    //  if(this.slingshotReleased)
    //     return;

    // calculate power and angle
    this.slingshotDragFromBall = (new pc.Vec2()).sub2(this.startPos, gesture.endNormalized);
    this.slingshotPower = pc.math.clamp(this.slingshotDragFromBall.length() / this.slingshotMaxDragDist, 0, 1);
    let dragAngle = -1 * Math.atan2(this.slingshotDragFromBall.x , this.slingshotDragFromBall.y * -1)  * 180 / Math.PI;

    // don't allow dragging up
    if(this.slingshotDragFromBall.y >= 0)
    {
        this.slingshotPower = 0;
        dragAngle = 0;
    }

    this.app.fire("ss:power",this.slingshotPower);

    this.SlingshotYRotator.setLocalEulerAngles(0, dragAngle, 0);
};

SlingShot.prototype.dragGestureFinish = function(gesture) {
    if (!this._slingshotEnabled)
        return;
    // release or reset
    if(this.slingshotPower > 0.1)
    {

        this.slingshotReleased = true;
    }
    else
    {
        // too weak
        console.log("too weak");
        this.slingshotPower = 0;
        this.SlingshotYRotator.setLocalEulerAngles(0, 0, 0);
        this.app.fire("ss:cancel");
    }
   
    //console.log(this.slingshotPower, 'power when released');
    this.Slingshot.enabled = false;
   
};

SlingShot.prototype.slingshotUpdate = function (dt) {
    if (!this._slingshotEnabled)
        return;
    if (this.slingshotReleased)
        this.slingshotReleasedElapsed += dt;
    // console.log(this.slingshotReleasedElapsed);
    if (this.slingshotReleased && this.slingshotReleasedElapsed >= this.slingshotReleaseDuration) {
        // shoot
        console.log("Shoot");
        this.updateSlingshotAnimation(0);
        var launchUserDir = this.SlingshotYRotator.forward;
        this.app.fire("ss:release", this.slingshotPower, this.SlingshotYRotator.forward);
        //console.log(this.slingshotPower, "sling shot power");

        // reset slingshot
        this.slingshotBall = null;
        this.slingshotReleased = false;
        this.slingshotReleasedElapsed = 0;
        this.updateSlingshotAnimation(0);
        this.slingshotPower = 0;
        this.slingshotDragGesture = null;
        this.slingshotDragFromBall = new pc.Vec2(0, 0);
    }

    else if (this.slingshotReleased) {
        // animate easeInOutExpo towards shooting
        let nAnim = this.slingshotReleasedElapsed / this.slingshotReleaseDuration;
        nAnim = this.easeInOutExpo(nAnim);
        nAnim = 1 - nAnim;
        nAnim *= this.slingshotPower;

        this.updateSlingshotAnimation(nAnim);
    }
    else {
        //console.log("Dragging - Not released");
        this.updateSlingshotAnimation(this.slingshotPower);
    }
};

SlingShot.prototype.updateSlingshotAnimation = function(nAnim)
{
    this.SlingshotV2_Tween.setLocalPosition(0, 1.0 + nAnim, 0);
};

SlingShot.prototype.easeInOutExpo = function(x)
{
    // https://easings.net/#easeInOutExpo
    return x === 0 ? 0
      : x === 1 ? 1
      : x < 0.5 ? Math.pow(2, 20 * x - 10) / 2
      : (2 - Math.pow(2, -20 * x + 10)) / 2;
};
