var BallOutlineTrigger = pc.createScript('ballOutlineTrigger');

// initialize code called once per entity
BallOutlineTrigger.prototype.initialize = function() {
    this.entity.collision.on('triggerenter', this.onTriggerEnter, this);
    this.entity.collision.on('triggerleave', this.onTriggerLeave, this);
};

BallOutlineTrigger.prototype.onTriggerEnter = function(entity) {
    if (entity.name == 'CricketBall') {
        entity.script.ball.setOutline(true);
        pc.app.fire('player:setball',entity);
        entity.script.ball.inRange = true;
    }
};

BallOutlineTrigger.prototype.onTriggerLeave = function(entity) {
    if (entity.script && entity.script.ball.tutorial != true){
        entity.script.ball.inRange = false;
        entity.script.ball.setOutline(false);
        if(entity.script.ball.hit == false) 
        {
            pc.app.fire('gm:resume');
            pc.app.fire('player:miss', entity.script.ball);
        } 
    }
};

// swap method called for script hot-reloading
// inherit your script state here
// BallOutlineTrigger.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/