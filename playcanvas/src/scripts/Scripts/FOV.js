var Fov = pc.createScript('fov');
Fov.attributes.add('targetFOV',{type:'number', default: 55, title: 'Pull Back FOV'});
// initialize code called once per entity

var release;
var lastFov;
Fov.prototype.initialize = function() {
    this.time = 0;
    this.startingFOV = this.entity.camera.fov;
    this.app.on('ss:power', this.setFOV, this);
    this.app.on('ss:release', this.resetFOV, this);
};

Fov.prototype.setFOV = function(blendWeight) {
        if(release != true)
    {
        this.entity.camera.fov = pc.math.lerp(this.startingFOV,this.targetFOV,blendWeight);
    }

};

Fov.prototype.resetFOV = function() {
    this.time = 0;
    lastFov = this.entity.camera.fov;
    release = true;
};

Fov.prototype.update = function(dt) {
    if(release == true)
    {
        this.entity.camera.fov = pc.math.lerp(lastFov, this.startingFOV, pc.math.smoothstep(0,1,this.time += dt * 5));

        if(this.time > 1)
        {
            release = false;
        }
    }
};

// swap method called for script hot-reloading
// inherit your script state here
// Fov.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/