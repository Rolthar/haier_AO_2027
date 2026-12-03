var LookAt = pc.createScript('lookAt');

LookAt.attributes.add("Target", {type: "entity", description:'The entity to follow'});
LookAt.attributes.add("Entity", {type: "entity", description:'The entity you want to follow the Target'});
LookAt.attributes.add("debugLine", {type: "boolean", title: 'DEBUG', default: false, description:'Enable 3D visualizer that will point from Target to Entity'});
LookAt.attributes.add("onStart", {type: "boolean", title: 'Enable On Start', default: false, description:'Begin following the Target Entity immediately'});
LookAt.attributes.add("autoReset", {type: "boolean", title: 'Auto reset look at ', default: false, description:'Automatically tweens back after set amount of time'});



//create script private variables

var initialRotation;
var lastRot;
var a;
var b;

LookAt.prototype.initialize = function() {
    //Proxy entity will follow the current target giving a quart rotation to transition to when newtarget() is called
    this.createProxyAssets();
    
    //Store initial angles of 'from' entity
    initialRotation = this.Entity.getRotation().clone();
    this.restingRotation = this.Entity.getRotation().clone();

    this.updateAngles = false;
    this.resetAngles = false;
    this.releaseTimer = 0;

    this.app.on('la:followTarget', this.newTarget, this);
    this.app.on('la:resetRotation', this.reset, this);

    if(this.onStart == true)
    {
        updateAngles = true;
        this.newTarget();
    }
};

LookAt.prototype.createProxyAssets = function() {
    this.proxyEntity = new pc.Entity();
    this.pE = new pc.Entity();
    this.debugMeasure = new pc.Entity();

    this.app.root.addChild(this.proxyEntity);
    this.proxyEntity.addChild(this.pE);
    this.pE.addChild(this.debugMeasure);

    this.debugMeasure.addComponent("render", {
    type: 'box',
    });

    this.debugMeasure.setLocalPosition(0,0,0.5);
};

LookAt.prototype.newTarget = function() {
    this.resetAngles = false;
    this.updateAngles = true;
    this.releaseTimer = 0;
    initialRotation = this.Entity.getRotation().clone();
};

LookAt.prototype.reset = function() {
    this.updateAngles = false;
    this.resetAngles = true;
    this.releaseTimer = 0;
    initialRotation = this.Entity.getRotation().clone();    
};

// update code called every frame
LookAt.prototype.update = function(dt) {

    //Set proxy entity to be 'from' entities position and to look at the target entity. Proxy entity neccesary to allow smooth lerping from and to target and back again
    this.proxyEntity.setPosition(this.Entity.getPosition());

    this.proxyEntity.lookAt(this.Target.getPosition());

    a = initialRotation;
    b = this.proxyEntity.getRotation();

    if(this.resetAngles == true)
    {
        let oldRot = new pc.Quat().slerp(a, this.restingRotation, pc.math.smoothstep(0,1,this.releaseTimer += dt * 0.5));
        this.Entity.setRotation(oldRot);

        if(this.releaseTimer>1)
        {
            this.resetAngles = false;
        }
    }

    if(this.updateAngles == true)
    {
        //slerp between initial rotaion angle and proxy entities current angle
        let newRot = new pc.Quat().slerp(a, b, (pc.math.smoothstep(0,1,this.releaseTimer += dt * 1)));
        this.Entity.setRotation(newRot);

        if(this.autoReset == true)
        {
            if(this.releaseTimer >= 1)
            {
                this.reset();
            }
        }
    }

    //DEBUG distance between proxy and target
    if(this.debugLine == true && this.Target != null)
    {
        this.proxyEntity.enabled = true;
        var dist = this.proxyEntity.getPosition().distance(this.Target.getPosition());
        this.proxyEntity.children[0].setLocalScale(0.05,0.05,dist * -1);
        this.proxyEntity.children[0].setLocalPosition(0,-0.15,0);
    }
    else
    {
        this.proxyEntity.enabled = false;
    }
};

// swap method called for script hot-reloading
// inherit your script state here
// LookAt.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/