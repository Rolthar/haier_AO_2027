var RandomImpulse = pc.createScript('randomImpulse');

// initialize code called once per entity
RandomImpulse.prototype.initialize = function() {
    this.entity.children.forEach((e) => {e.rigidbody.applyImpulse(pc.math.random(-100,100),pc.math.random(-20,100),5);});
};

// update code called every frame
RandomImpulse.prototype.update = function(dt) {

};

// swap method called for script hot-reloading
// inherit your script state here
// RandomImpulse.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/