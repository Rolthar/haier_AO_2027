var Ball = pc.createScript('ball');

Ball.attributes.add('outline', {
    type: 'entity',
    title: 'Outline'
});

Ball.attributes.add('outlineW', {
    type: 'entity',
    title: 'Outline White'
});

// initialize code called once per entity
Ball.prototype.initialize = function() {
    this.entity.scored = false;
    this.entity.collision.on('collisionstart', this.onCollisionStart, this);
    this.entity.collision.on('triggerenter', this.onTriggerEnter, this);
    this.bounceVec = new pc.Vec3(0,0.7,0);
    this._firstBounce = false;
    this._tutorial = false;
    this.inRange = false;
    this._tutorialLock = false;
    this.hit = false;
    if (!this.tutorial) {
        this.destroyBall();
    }

    Ball.allBallsCount = Ball.allBallsCount ?? 0;
    Ball.allBallsCount++;

    this._bId = Ball.allBallsCount;
    Ball.latestBall = this;

    console.log(">>> bid " + this._bId);
};

Ball.prototype.onCollisionStart = function(result) {
    if (result.other.rigidbody && !this._firstBounce) {
        this.app.fire("ball:groundImpact");
        this._firstBounce = true;
        var dir = this.bounceVec;
        this.entity.rigidbody.applyImpulse(dir);
    }
};

Ball.prototype.setOutline = function(enabled) {
    if (this.outline) {
        this.outline.enabled = enabled;
    }
};

Ball.prototype.ballHit = function() {
    this.hit = true;
    this._hitPos = this.entity.getPosition().clone();
    //this.destroyBall();
};

Ball.prototype.destroyBall = function() {
    // //destroy in x seconds
    // setTimeout(function() {
    //     //this.app.root.removeChild(this.entity);
    //     if (this.hit && !this.entity.scored) {
    //         var distance = this._hitPos.distance(this.entity.getPosition());
    //         pc.app.fire("gm:checkDistance", distance);
    //     }
    //     this.entity.tags.clear();
    //     //this.entity.destroy();
    // }.bind(this), 2100);
};

Ball.prototype.update = function(dt) {
    /*var start = this.entity.getPosition().clone();
    for(var x = -1; x <= 1; x += 0.5)
    {
        for(var z = -1; z <= 1; z += 0.5)
        {
            // var worldLayer = this.app.scene.layers.getLayerById(pc.LAYERID_WORLD);
            this.app.drawLine(new pc.Vec3(start.x, start.y, start.z), new pc.Vec3(start.x + x, start.y + 10, start.z + z), pc.Color.GREEN, false);
        
            var color = this.entity.rigidbody.type == 'static' ? pc.Color.RED : pc.Color.YELLOW;
            this.app.drawLine(new pc.Vec3(start.x, start.y, start.z), new pc.Vec3(start.x + x, start.y, start.z + z + 10), color, false);
        }
    }*/

    var pos = this.entity.getPosition();
    if(pos.x == 0 && pos.y == 0 && pos.z == 0)
    {
        this.entity.setPosition(this.startPosition.clone());
        console.log("fix start position!", this.entity.getPosition());
    }

    if (this.tutorial && !this._tutorialLock) {
        
        if(this.entity.getPosition().z < 3.5  && !this.hit){
            console.log("set rb static");
            this.entity.rigidbody.type = 'static';
            this._tutorialLock = true;
        }
    }

    if(this.hit == true)
    {
        this.outlineW.enabled = false;
    }

    if(this == Ball.latestBall)
    {
        //if(this.hit)
        {
            this.moveListenerElapsed = this.moveListenerElapsed ?? 0;
            this.moveListenerElapsed += dt;
            if(this.moveListenerElapsed >= 0.5)
            {
                this.moveListenerElapsed = 0;
                this.app.fire("ball:moved", { bId: this._bId, pos: this.entity.getPosition().clone() });
            }
        }
    }
    // else
    // {
    //     console.log("> not main ball " + this._bId + " not " + Ball.latestBall._bId);
    // }
};

// swap method called for script hot-reloading
// inherit your script state here
// Ball.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/