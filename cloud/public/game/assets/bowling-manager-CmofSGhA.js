var BowlingManager = pc.createScript('bowlingManager');

BowlingManager.attributes.add('Entities', {
    type: 'json',
    schema: 
    [
        {
            name: 'bowler',
            title: 'Bowler',
            type: 'entity',
        },
    ]
});

BowlingManager.attributes.add('Assets', {
    type: 'json',
    schema: 
    [
        {
            name: 'ballTemplate',
            title: 'Ball Template',
            type: 'asset',
            assetType: 'template',
        },
    ]
});

BowlingManager.attributes.add('Settings', {
    type: 'json',
    schema: 
    [
        {
            name: 'debugMode',
            title: 'Debug Mode',
            type: 'boolean',
            default: false,
        },
        {
            name: 'defaultBallZForce',
            title: 'Default Ball Z Force',
            type: 'number',
            default: -3,
        },
        {
            name: 'inSwingerBounceHeightMin',
            title: 'In Swinger Bounce Height Min',
            type: 'number',
            default: 0.25,
        },
        {
            name: 'inSwingerBounceHeightMax',
            title: 'In Swinger Bounce Height Max',
            type: 'number',
            default: 0.4,
        },
        {
            name: 'inSwingerXMin',
            title: 'In Swinger X Min',
            type: 'number',
            default: -0.1,
        },
        {
            name: 'inSwingerXMax',
            title: 'In Swinger X Max',
            type: 'number',
            default: -0.15,
        },
        {
            name: 'inSwingerTorque',
            title: 'In Swinger Torque',
            type: 'number',
            default: -3,
        },
        {
            name: 'outSwingerBounceHeightMin',
            title: 'Out Swinger Bounce Height Min',
            type: 'number',
            default: 0.25,
        },
        {
            name: 'outSwingerBounceHeightMax',
            title: 'Out Swinger Bounce Height Max',
            type: 'number',
            default: 0.4,
        },
        {
            name: 'outSwingerXMin',
            title: 'Out Swinger X Min',
            type: 'number',
            default: 0,
        },
        {
            name: 'outSwingerXMax',
            title: 'Out Swinger X Max',
            type: 'number',
            default: 0.1,
        },
        {
            name: 'OutSwingerTorque',
            title: 'Out Swinger Torque',
            type: 'number',
            default: 3,
        },
        {
            name: 'bouncerBounceHeightMin',
            title: 'Bouncer Bounce Height Min',
            type: 'number',
            default: 0.6,
        },
        {
            name: 'bouncerBounceHeightMax',
            title: 'Bouncer Bounce Height Max',
            type: 'number',
            default: 0.8,
        },
        {
            name: 'bouncerXMin',
            title: 'Bouncer X Min',
            type: 'number',
            default: -0.05,
        },
        {
            name: 'bouncerXMax',
            title: 'Bouncer X Max',
            type: 'number',
            default: 0.05,
        },
        {
            name: 'bouncerZForce',
            title: 'bouncer Z Force',
            type: 'number',
            default: -2.5,
        },
    ]
});


// initialize code called once per entity
BowlingManager.prototype.initialize = function() {
    this._rs = ["11QJ62wS7hs8LIerrbjfPdSoHL3mok69","A15Dn8EM7vFPB43GDGrMWLvUoUkjpt8w","A15Dn8EM7vFPB43GDGrMWLvUoUkjpt8w","hhxbzHzIrxXA0MkInZTwCEh6X9vBNmhn","hhxbzHzIrxXA0MkInZTwCEh6X9vBNmhn"];
    this._rsIndex = 0;
    this.app.on('bm:launchball', this.startLaunch, this);
        
    /*
    // anim.on('animEvent:bowl') doesn't work when switching tabs
    // so a timeout is used instead in startLaunch()
    if (this.Entities.bowler) 
    {
        this.Entities.bowler.anim.on('animEvent:bowl', this.launchBall, this);
    }*/
    

    if (this.Settings.debugMode) console.log("Bowling Manager Debug Mode Enabled");

    //available bowling modes
    this._bowlMode = {
        InSwinger: 'inswinger',
        OutSwinger: 'outswinger',
        Bouncer: 'bouncer',
    };

    this._currentBowlMode = this._bowlMode.Bouncer;
    this._currentBounceVec = new pc.Vec3(0,0.7,0);
    this._currentBounceDir = new pc.Vec3(0, 0.3, this.Settings.defaultBallZForce);
    this._currentTorqueVec = new pc.Vec3(0, 0, -3);
    this._tutorialBall = true; 
};

BowlingManager.prototype.startLaunch = function () {
    if (this.Entities.bowler) {
        pc.app.fire("bm:bowlerSpawn");
        this.Entities.bowler.enabled = true;
        this.Entities.bowler.anim.reset();
        // throw the ball
        // this 'animEvent:bowl' is designed to fire after 2.5 seconds 
        // this replaces anim.on('animEvent:bowl')
        setTimeout(this.launchBall.bind(this), 2500); 

        setTimeout(function () {
            this.Entities.bowler.enabled = false;
        }.bind(this), 3300);
    }
};

BowlingManager.prototype.launchBall = function () {
    if (this.Assets.ballTemplate) {
        // Select Ball Type
        this.selectBallType();
        //Spawn Ball Template
        var ballAsset = this.Assets.ballTemplate.resource.instantiate();
        if (this._tutorialBall) {
            this._tutorialBall = false;
            ballAsset.script.ball.tutorial = true;
        }
        ballAsset.setPosition(this.entity.getPosition().clone());
        ballAsset.script.ball.startPosition = (this.entity.getPosition().clone());

        this.app.root.addChild(ballAsset);
        //Launch
        ballAsset.script.ball.bounceVec = this._currentBounceVec;
        //Apply torque
        if (this._currentBowlMode == this._bowlMode.InSwinger || this._currentBowlMode == this._bowlMode.OutSwinger) {
            ballAsset.rigidbody.applyTorqueImpulse(this._currentTorqueVec);
        }
        ballAsset.rigidbody.applyImpulse(this._currentBounceDir);
    }
};

BowlingManager.prototype.selectBallType = function() {
    var randKey = Math.floor(Math.random() * Object.keys(this._bowlMode).length);
    var randBowlMode = this._bowlMode[Object.keys(this._bowlMode)[randKey]];
    
    switch (randBowlMode) {

        case this._bowlMode.InSwinger:
            if (this.Settings.debugMode) console.log("InSwinger Mode Selected");
            this._currentBowlMode = this._bowlMode.InSwinger;
            this._currentBounceVec.y = this.getRandomArbitrary(this.Settings.inSwingerBounceHeightMin,this.Settings.inSwingerBounceHeightMax);
            this._currentBounceDir.x = this.getRandomArbitrary(this.Settings.inSwingerXMin,this.Settings.inSwingerXMax);
            this._currentBounceDir.z = this.Settings.defaultBallZForce;
            this._currentTorqueVec.z = this.Settings.inSwingerTorque;
            pc.app.fire("bm:inSwingerBall");
            break;
        case this._bowlMode.OutSwinger:
            if (this.Settings.debugMode) console.log("OutSwinger Mode Selected");
            this._currentBowlMode = this._bowlMode.OutSwinger;
            this._currentBounceVec.y = this.getRandomArbitrary(this.Settings.outSwingerBounceHeightMin,this.Settings.outSwingerBounceHeightMax);
            this._currentBounceDir.x = this.getRandomArbitrary(this.Settings.outSwingerXMin,this.Settings.outSwingerXMax);
            this._currentBounceDir.z = this.Settings.defaultBallZForce; // use default defaultBallZForce it's pretty close to hard coded -3 anyway
            this._currentTorqueVec.z = 3;
            pc.app.fire("bm:outSwingerBall");
            break;
        case this._bowlMode.Bouncer:
            if (this.Settings.debugMode) console.log("Bouncer Mode Selected");
            this._currentBowlMode = this._bowlMode.Bouncer;
            this._currentBounceVec.y = this.getRandomArbitrary(this.Settings.bouncerBounceHeightMin,this.Settings.bouncerBounceHeightMax);
            this._currentBounceDir.x = this.getRandomArbitrary(this.Settings.bouncerXMin,this.Settings.bouncerXMax);
            this._currentBounceDir.z = this.Settings.bouncerZForce;
            pc.app.fire("bm:bouncerBall");
            break;
        default:
            if (this.Settings.debugMode) console.log("invalid mode");
            break;
    }
};

BowlingManager.prototype.getRandomArbitrary = function (min, max) 
{
    if (this._rsIndex > this._rs.length) {
        this._rsIndex = 0;
    }
    var myrng = new Math.seedrandom(this._rs[this._rsIndex]);
    this._rsIndex++;
  return myrng() * (max - min) + min;
};

// swap method called for script hot-reloading
// inherit your script state here
// BowlingManager.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/