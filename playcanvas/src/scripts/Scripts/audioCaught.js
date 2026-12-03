var AudioCaught = pc.createScript('audioCaught');
/*
    As per

    Caught:
    alternate between
    caught_out.mp3
    out_01.mp3
    008633125-cricket-match-appeal-owzat.wav
 */
AudioCaught.prototype.initialize = function() {

    this.nextSlotIndex = 0;
    this.slotsToPlay = 
    [
        "Random 1", 
        "Random 2", 
        "Random 3",
    ];

    this.app.on("tm:enemyHit", this.triggerAudio.bind(this));
};

AudioCaught.prototype.triggerAudio = function() {
    //console.log(">>>>> AudioCaught.triggerAudio()");

    this.entity.sound.play(this.slotsToPlay[this.nextSlotIndex]);

    this.nextSlotIndex = (this.nextSlotIndex + 1) % this.slotsToPlay.length;

};
