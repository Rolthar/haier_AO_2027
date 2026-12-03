var RandomAnimation = pc.createScript('RandomAnimation');

RandomAnimation.attributes.add('animations', { type: 'asset', assetType: 'animation', array: true });
RandomAnimation.attributes.add('animationName', { type: 'string' });
// initialize code called once per entity
RandomAnimation.prototype.initialize = function() {
    this._rs = ["11QJ62wS7hs8LIerrbjfPdSoHL3mok69","A15Dn8EM7vFPB43GDGrMWLvUoUkjpt8w","A15Dn8EM7vFPB43GDGrMWLvUoUkjpt8w","hhxbzHzIrxXA0MkInZTwCEh6X9vBNmhn","hhxbzHzIrxXA0MkInZTwCEh6X9vBNmhn"];
    this._rsIndex = 0;
    if(this.entity.anim && this.animations.length > 0)
    {
        var randomIndex = this.getRandomInt(0,this.animations.length-1);
        //console.log("The random int is: "+ randomIndex);
        this.entity.anim.assignAnimation(this.animationName,this.animations[randomIndex].resource,'Base');
    }
    
};

RandomAnimation.prototype.getRandomInt = function (min, max) {
  if (this._rsIndex >this._rs.length){
        this._rsIndex = 0;
    }
    var myrng = new Math.seedrandom(this._rs[this._rsIndex]);
    this._rsIndex++;
    min = Math.ceil(min);
    max = Math.floor(max);
    return Math.floor(myrng() * (max - min + 1)) + min;
};
