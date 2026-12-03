var CricketPlayer = pc.createScript('cricketPlayer');

CricketPlayer.attributes.add('Settings', {
    type: 'json',
    schema:
        [
            {
                name: 'playerHitAnimTrigger',
                title: 'Player Hit Anim Trigger',
                type: 'string',
                default: 'anim:Swing',
            },
            {
                name: 'mainCam',
                title: 'Main Camera',
                type: 'entity',
            },
            {
                name: 'powerMultiplier',
                title: 'Power Multiplier',
                type: 'vec3', 
                default: [30, 25, 12], 
            },
        ]
});



// CricketPlayer.attributes.add('Animation', {
//     type: 'json',
//     schema:
//         [
//             {
//                 name: 'regularSwing',
//                 title: 'Regular Swing',
//                 type: 'asset',
//                 assetType:'animation',
//             },
//             {
//                 name: 'blockSwing',
//                 title: 'Block Swing',
//                 type: 'asset',
//                 assetType:'animation',
//             },
//         ]
// });

// initialize code called once per entity
// CricketPlayer.prototype.initialize = function () {
//     //this.app.mouse.on(pc.EVENT_MOUSEDOWN, this.hitBall, this);
//     this._currentBall = null;
//     this._launchPow;
//     this.dir = new pc.Vec3();
// };

CricketPlayer.prototype.initialize = function () {
    //this.app.mouse.on(pc.EVENT_MOUSEDOWN, this.hitBallAnim, this);
    this.app.on('ss:release', this.hitBallAnim, this);
    this.app.on('ss:cancel', this.tweenBat, this);
    this.app.on('gm:gameOver', this.tweenBat, this);
    this.app.on('ss:power', this.setBatAnim, this);
    this.app.on('ss:slingPull', this.stopTweens, this);
    this.entity.anim.on('animEvent:hit', this.hitBall, this);
    this.app.on('player:setball', this.setCurrentBall, this);

    
    

    this._currentBall = null;
    this._tutorial = true;
    this._launchPow;
    this._hitInProgress = false;
    this.dir = new pc.Vec3();
    this.tweens = {};
};

CricketPlayer.prototype.hitBallAnim = function (pow, dir) {
    this._hitInProgress = false;
    var pullBackLayer = this.entity.anim.findAnimationLayer('PullBack');
    var baseLayer = this.entity.anim.baseLayer;

    this._launchPow = pow * 12;
    this.dir = dir;
    this.dir.z = 10;
    this.dir.normalize();
    this.dir.x = this.dir.x * (pow * this.Settings.powerMultiplier.x);
    this.dir.y = this.dir.y * (pow * this.Settings.powerMultiplier.y);
    this.dir.z = this.dir.z * (pow * this.Settings.powerMultiplier.z);
    console.log(this.dir);
    if (this.entity.anim) {
        this.entity.anim.setTrigger(this.Settings.playerHitAnimTrigger);
    }

    // if(pow < 0.6)
    // {
    //     pc.app.fire('player:block');
    //     this.entity.anim.setBoolean('Block', true);
    //     pullBackLayer.weight = 1;
    //     baseLayer.weight = 0;
    //     this.dir.x *= 0.8;
    //     this.dir.y *= 0.8;
    //     this.dir.z *= 0.8;
    //     this.app.fire("gm:resume");
    // }
    // else
    // {
    //     pc.app.fire('player:bigSwing');
    //     this.entity.anim.setBoolean('Block', false);
    //     pullBackLayer.weight = 1;
    //     baseLayer.weight = 0;
    // }

    pc.app.fire('player:bigSwing');
        this.entity.anim.setBoolean('Block', false);
        pullBackLayer.weight = 1;
        baseLayer.weight = 0;

    if (this._tutorial){
        this.dir.x = 0;
        this.dir.y = 1;
        this.dir.z = 10;
        
        //this._currentBall.rigidbody.type = 'dynamic';
    }
   
};

CricketPlayer.prototype.setBatAnim = function (blendWeight) {
    if (this.entity.anim) {
        var animlayer = this.entity.anim.findAnimationLayer("PullBack");
        if (animlayer != null) {
            animlayer.weight = blendWeight;
        }
    }
};

CricketPlayer.prototype.setCurrentBall = function (ball) {
        this._currentBall = ball;
        console.log("setting current ball");

};

CricketPlayer.prototype.hitBall = function () {
    if (!this._hitInProgress) {
       
        this._hitInProgress = true;
        if (this._currentBall != null && this._currentBall.script && !this._currentBall.hit) {
            if (this._currentBall.script.ball.inRange == true) {
                pc.app.fire('player:hit', this._currentBall);
                this._currentBall.rigidbody.type = 'dynamic';
                if(this._tutorial){
                    this._tutorial = false;
                }
                //this.app.fire("gm:updateScore", 2);
                console.log("Hit balll");
                this._currentBall.hit = true;
                this._currentBall.reparent(this.app.root);
                this._currentBall.rigidbody.applyImpulse(this.dir);
                this._currentBall.script.ball.ballHit();

                // comment
                pc.app.fire('player:hit_impulse', this._currentBall);

                if (this.Settings.mainCam != null) {
                    this.Settings.mainCam.script.lookAt.Target = this._currentBall;
                    this.Settings.mainCam.script.lookAt.updateAngles = true;
                    this.Settings.mainCam.script.lookAt.newTarget();
                }
            }
        }
        this.tweenBat();
    }
};

CricketPlayer.prototype.stopTweens = function () {
    if (this.tweens.pullBackLayer) {
        this.tweens.pullBackLayer.stop();
    }

    if (this.tweens.baseLayer) {
        this.tweens.baseLayer.stop();
    }
};
    

CricketPlayer.prototype.tweenBat = function () {
    
    this.stopTweens();
    var tween_amount = { value: 0 };
    var animlayer = this.entity.anim.findAnimationLayer("PullBack");
    if (animlayer != null) {
        tween_amount.value = animlayer.weight;
    }
    this.tweens.pullBackLayer = this.app.tween(tween_amount).to({ value: 0 }, 2, pc.SineOut)
        .on('update', function () {
            if (animlayer != null) {
                animlayer.weight = tween_amount.value;
            }
        })
        .delay(0.2)
        .start();

    var baseLayer_tween_amount = { value: 0 };
    var baseLayer = this.entity.anim.baseLayer;
    this.tweens.baseLayer = this.app.tween(baseLayer_tween_amount).to({ value: 1}, 1, pc.SineOut)
        .on('update', function () {
            if (baseLayer != null) {
                baseLayer.weight = baseLayer_tween_amount.value;
            }
        })
        .delay(0)
        .start();
    
};

CricketPlayer.prototype.getRandomArbitrary = function (min, max) {
    return Math.random() * (max - min) + min;
};

function mapRange(value, low1, high1, low2, high2) {
    return low2 + (high2 - low2) * (value - low1) / (high1 - low1);
}

// // update code called every frame
// CricketPlayer.prototype.update = function(dt) {

// };




//entToEffectNotNull[i].anim.setTrigger(r.animationTrigger);

// swap method called for script hot-reloading
// inherit your script state here
// CricketPlayer.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/