var SlingshotStretch = pc.createScript('slingshotStretch');

SlingshotStretch.attributes.add('transformVS', {type: 'asset'});
SlingshotStretch.attributes.add('shaderFloatTweener', {type: 'entity'});
SlingshotStretch.attributes.add('colourRamp', {type: 'curve', color: 'rgba'});

SlingshotStretch.prototype.initialize = function() {
    this.mat = this.entity.model.model.meshInstances[0].material;
    this.mat.chunks.transformVS = this.transformVS.resource;
    this.mat.update(); 
};

SlingshotStretch.prototype.update = function(dt) 
{
    // tweenerVal tweens between 1.0 and 2.0
    var tweenerVal = this.shaderFloatTweener.getLocalPosition().y;
    
    // rescale (Arrow bits to suit new positioning)
    var tweenerVal2 = tweenerVal - 1.0; // bring to 0-1 range from 1-2 range
    tweenerVal2 *= 1.2; // scale
    tweenerVal2 += 0.14; // offset
    this.mat.setParameter('stretchFactor', tweenerVal2);
    
    var colorArrayFromRamp = this.colourRamp.value(tweenerVal - 1.0);
    this.mat.emissive = new pc.Color(colorArrayFromRamp);
    this.mat.update();
    
    //pc.app.fire("screenshake", (tweenerVal - 1.0) - 0.8);
};