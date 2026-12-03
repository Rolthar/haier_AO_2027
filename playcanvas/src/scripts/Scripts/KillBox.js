var KillBox = pc.createScript('killBox');
KillBox.attributes.add('tag',{type:'string',title:'Tag to look for'});

// initialize code called once per entity
KillBox.prototype.initialize = function() {
    this.entity.collision.on("triggerenter", this.destroyOther, this);
};

KillBox.prototype.destroyOther = function(other) {
    if(other.tags.has(this.tag))
    {
        other.destroy();
    }
};

// update code called every frame
KillBox.prototype.update = function(dt) {

};

// swap method called for script hot-reloading
// inherit your script state here
// KillBox.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/