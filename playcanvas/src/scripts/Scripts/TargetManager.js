// script version: 1.0.25
var TargetManager = pc.createScript('targetManager');
TargetManager.attributes.add('Game', {
    type: 'json',
    schema:
        [
            {
                name: 'mode',
                type: 'string',
                title: 'Target Mode',
                default: 'simpleTarget',
                enum: [
                    { 'Simple Target': 'simpleTarget' },
                    { 'Whack a Mole': 'whackaMole' },
                    { 'Static': 'static' }
                ]
            },
            {
                name: 'nextTarget',
                type: 'string',
                title: 'Next target Event',
                default: 'tm:nextTarget',
            },
            {
                name: 'beginTargetsEvent',
                type: 'string',
                title: 'Begin Targets Event',
                default: 'tm:begin',
            },
            {
                name: 'successorMode',
                type: 'boolean',
                title: 'Change to next on Hit',
                default: true,
            },
            {
                name: 'onStart',
                type: 'boolean',
                title: 'On Start',
                default: true,
            },
            {
                name: 'tutorialMode',
                type: 'boolean',
                title: 'Tutorial Mode',
                default: true,
            },
        ]
});

TargetManager.prototype.initialize = function() {
    this.targets = this.entity.children;
    this.targets.forEach((e) => e.enabled = true);

    if(this.Game.mode != 'static')
    {
        this.targets.forEach((e) => e.script.target.disableTarget());
    }

    if(this.Game.tutorialMode != false)
    {
        this.tutorial = true;
    }
    else
    {
        this.tutorial = false;
    }

    this.curTarget = 0;
    this.tLength = this.targets.length - 1;

    if(this.Game.onStart == true)
    {
        this.beginTargets();
    }
    else
    {
        this.app.once(this.Game.beginTargetsEvent, this.beginTargets, this);
    }
};

TargetManager.prototype.beginTargets = function(){
    this.targets[this.curTarget].script.target.enableTarget();
    
    this.app.on(this.Game.nextTarget, this.enemyHit, this);
    //this.app.on("tm:targetHit", this.targetHit, this);
    //this.app.on("tm:enemyHit", this.enemyHit, this);
};

TargetManager.prototype.targetHit = function() {
    if(this.Game.mode != 'static')
    {
        if(this.Game.successorMode == true)
        {
            console.log('that game mode is not static');
            this.targets[this.curTarget].script.target.disableTarget();
            this.curTarget +=1;

            if(this.curTarget > this.tLength)
            {
                this.curTarget = 0;
            }
            
            let t = this.curTarget;
            this.targets[t].script.target.enableTarget();
        }
    }
    if(this.tutorial == true)
    {
        this.app.fire('tm:tutorialOver');
        this.tutorial = false;
    }

    console.log('Target Mode set to ' + this.Game.mode);

};

TargetManager.prototype.enemyHit = function() {
   if(this.tutorial != true)
        {
        //console.log(this.targets[this.curTarget]);
        this.targets[this.curTarget].script.target.disableTarget();
        this.curTarget +=1;

        if(this.curTarget > this.tLength)
        {
            this.curTarget = 0;
        }
        
        let t = this.curTarget;
        this.targets[t].script.target.enableTarget();

        this.app.fire('tm:enableTargetIndex', this.curTarget);
    }
};
// update code called every frame
TargetManager.prototype.update = function(dt) {

};

// swap method called for script hot-reloading
// inherit your script state here
// TargetManager.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/