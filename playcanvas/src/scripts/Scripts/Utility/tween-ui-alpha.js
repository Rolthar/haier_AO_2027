var TweenUiAlpha = pc.createScript('tweenUiAlpha');

TweenUiAlpha.attributes.add('textEntity', { type: 'entity', title: 'Text Entity' });
TweenUiAlpha.attributes.add('type', { type: 'string', title: 'Type', default: 'shadow'});

// initialize code called once per entity
TweenUiAlpha.prototype.initialize = function() {
    setTimeout(this.tweenAlpha('shadow'),5000);
};

// update code called every frame
TweenUiAlpha.prototype.tweenAlpha = function(type){
    var color = new pc.Color(0, 0, 0, 0);
    if(type == 'shadow'){
        color = this.textEntity.element.shadowColor.clone();
    }else if (type == 'outline'){
        color = this.textEntity.element.outlineColor.clone();
    }

    var tween_amount = { value: 0 };
    this.app.tween(tween_amount)
        .to({ value: 1 }, 1.0, pc.SineInOut)
        .loop(true)
        .yoyo(true)
        .on('update', function () {
            //console.log("Tweening: " +tween_amount.value);
            if(type == 'shadow'){
                this.textEntity.element.shadowColor = new pc.Color(color.r,color.g,color.b,tween_amount.value);
            }else{
                this.textEntity.element.outlineColor = new pc.Color(color.r,color.g,color.b,tween_amount.value);
            }
            
        }.bind(this))
        .start();
   
    // console.log("as"+ color.a);
    // this.tweenValue = color.a;
    // this.tweens.customFloat = this.app.tween(this.tweenCustomFloat)
    //     .to({ value: to }, 1, pc.SineOut)
    //     .loop(true)
    //     .yoyo(true);

    // this.tweens.customFloat.on('update', function () {
    //     console.log('alpha'+this.tweenCustomFloat.value);
    // }.bind(this));
};

// swap method called for script hot-reloading
// inherit your script state here
// TweenUiAlpha.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/