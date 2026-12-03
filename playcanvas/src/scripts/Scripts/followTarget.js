var FollowTarget = pc.createScript('followTarget');
FollowTarget.attributes.add('follower',{type:'entity',title: 'Follower', 
description: 'The entity that will be following the target'});
FollowTarget.attributes.add('event',{type:'string', default: 'player:kick', title: 'Target Event', 
description: 'The event that has the new target set on it. Needs to be the first argument'});
FollowTarget.attributes.add('offset', {type:"vec3", title:'Offset', 
description:'Positional offset in world space of followed target'});

// initialize code called once per entity
FollowTarget.prototype.initialize = function() {
    this.newTarget = false;
    this.target = null;
    this.app.on(this.event, this.setTarget, this);
};


FollowTarget.prototype.setTarget = function(ball) {
    this.target = ball;
    this.newTarget = true;
};

// update code called every frame
FollowTarget.prototype.update = function (dt) {
    if (this.newTarget != false) {
        if (this.target == null) {
            this.newTarget = false;
        }
       
        var targetPosition = this.target.getPosition();
        var newPosition = targetPosition.add(this.offset);
        if (newPosition.z < 120) {
            this.follower.setPosition(newPosition);
        }
        this.follower.lookAt(this.target.getPosition());

    }

};

// swap method called for script hot-reloading
// inherit your script state here
// FollowTarget.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/