var ResolutionScale = pc.createScript('resolutionScale');

ResolutionScale.attributes.add('Scale', {type: 'number', default:1});


// initialize code called once per entity
ResolutionScale.prototype.initialize = function() {
    
    this.app.graphicsDevice.maxPixelRatio = this.Scale;
    
    this.app.on("RaiseScale",this.IncreaseResolution,this);
    this.app.on("LowerScale",this.LowerResolution,this);
};

// update code called every frame
ResolutionScale.prototype.update = function(dt) {
};


ResolutionScale.prototype.IncreaseResolution = function() {
    //console.log("ResolutionFunctionFIRED");
    this.app.graphicsDevice.maxPixelRatio += 0.1;
};

ResolutionScale.prototype.LowerResolution = function() {
    //console.log("ResolutionFunctionFIRED");
    this.app.graphicsDevice.maxPixelRatio -= 0.1; 
};
// swap method called for script hot-reloading
// inherit your script state here
// ResolutionScale.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/