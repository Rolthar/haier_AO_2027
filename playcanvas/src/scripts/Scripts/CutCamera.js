var CutCamera = pc.createScript('cutCamera');
CutCamera.attributes.add('nextCam',{type: 'entity', title: 'Cut to Camera'});
CutCamera.attributes.add('camResScale', {type: 'number', default:1, title:'Camera Resolution multiplier'});
CutCamera.attributes.add('delay',{type: 'number', title: 'Time amount'});
CutCamera.attributes.add('startDelay',{type: 'number', title: 'Start Delay'});
CutCamera.attributes.add('eventName',{type: 'string', title: 'Event Name'});
CutCamera.attributes.add('cutBack',{type: 'boolean', default: true, title: 'Cut Back'});

CutCamera.attributes.add('ccEventStart',{type: 'string', default: 'cc:cutsceneStart',title: 'Fire Start event'});
CutCamera.attributes.add('ccEventEnd',{type: 'string', default: 'cc:cutsceneEnd', title: 'Fire End event'});

// initialize code called once per entity
CutCamera.prototype.initialize = function() {
    this.app.on(this.eventName, function(){this.beginStartDelay = true;}, this);

    this.originalPriority = this.nextCam.camera.priority;

    this.mainCamera = this.app.root.findByTag('MainCamera')[0];
    this.nextCam.camera.enabled = false;
    this.beginStartDelay = false;
    this.beginTimer = false;
    this.timer = 0;
    this.startDelayTimer = 0;
    this.resolutionScale = 1;
    this.warmUpDelay = 0;
};

CutCamera.prototype.disableMain = function() {
    this.disablePost(this.mainCamera);
    this.mainCamera.camera.enabled = false;
};

CutCamera.prototype.enableMain = function() {
    this.mainCamera.camera.enabled = true;
    this.enablePost(this.mainCamera);
};

CutCamera.prototype.cut = function() {

    this.enablePost(this.nextCam);
    this.nextCam.camera.enabled = true;
    this.disableMain();
    this.app.graphicsDevice.maxPixelRatio = this.resolutionScale * this.camResScale;
    this.nextCam.camera.priority = this.originalPriority + 10;
    this.timer = 0;
    this.beginTimer = true;
};

CutCamera.prototype.cutAway = function() {
    this.enableMain();
    this.nextCam.camera.enabled = false;
    this.app.graphicsDevice.maxPixelRatio = this.resolutionScale;
    this.disablePost(this.nextCam);
    this.app.fire(this.ccEventEnd);
    this.nextCam.camera.priority = this.originalPriority;
    this.beginTimer = false;
};

CutCamera.prototype.disablePost = function(cam) {
    if(cam.script.vignette)
    {
        cam.script.vignette.enabled = false;
    }
};

CutCamera.prototype.enablePost = function(cam) {
    if(cam.script.vignette)
    {
        cam.script.vignette.enabled = true;
    }
};

// update code called every frame
CutCamera.prototype.update = function(dt) {
    if(this.cutBack == true)
    {
        if (this.beginTimer == true) {
            this.timer += dt;
            if (this.timer > this.delay) {
                this.cutAway();
            }
        }
    }

    if(this.beginStartDelay == true)
    {
        this.startDelayTimer += dt;
        if(this.startDelayTimer > this.startDelay)
        {
            this.app.fire(this.ccEventStart);
            this.warmUpDelay += dt;
            if(this.warmUpDelay > 0.1)
            {
                this.cut();
                this.warmUpDelay = 0;
                this.startDelayTimer = 0;
                this.beginStartDelay = false;
            }
        }
    }
};

// swap method called for script hot-reloading
// inherit your script state here
// CutCamera.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/