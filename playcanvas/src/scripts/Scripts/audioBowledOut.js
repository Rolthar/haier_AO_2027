var AudioBowledOut = pc.createScript('audioBowledOut');

/*
    As per

    Bowled:
    out.mp3 first time
    out (2).mp3 remaining times
 */

AudioBowledOut.prototype.initialize = function() {
    this.firedOnce = false;

    this.app.on("player:miss", this.triggerAudio.bind(this));
};

AudioBowledOut.prototype.triggerAudio = function() {
    //console.log(">>>>> AudioBowledOut.triggerAudio()");

    if(this.firedOnce)
    {
        this.entity.sound.play("Other SFX");
    }
    else
    {
        this.firedOnce = true;
        this.entity.sound.play("First SFX");
    }

};
