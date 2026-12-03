var ScrollingTexture = pc.createScript('scrollingTexture');

ScrollingTexture.attributes.add('materialAsset', {
    type: 'asset'
});

ScrollingTexture.attributes.add('speed', {
    type: 'vec2'
});

ScrollingTexture.tmp = new pc.Vec2();

// initialize code called once per entity
ScrollingTexture.prototype.initialize = function() {
    // get the material that we will animate
    if (this.materialAsset) {
        this.material = this.materialAsset.resource;
        //console.log("Found Resource: " + this.materialAsset.name);
    }
};

// update code called every frame
ScrollingTexture.prototype.update = function(dt) {
    var tmp = ScrollingTexture.tmp;
    
    // Calculate how much to offset the texture
    // Speed * dt
    tmp.set(this.speed.x, this.speed.y);
    tmp.scale(dt);

    // Update the diffuse and normal map offset values
    //this.material.opacityMapOffset = this.material.diffuseMapOffset.add(tmp);
    this.material.opacityMapOffset.add(tmp);
    this.material.update();

    // if(window.location.href.includes("causelag"))
    // {
    //     function mySlowFunction(baseNumber) {
    //         console.time('mySlowFunction');
    //         let result = 0;	
    //         for (var i = Math.pow(baseNumber, 7); i >= 0; i--) {		
    //             result += Math.atan(i) * Math.tan(i);
    //         };
    //         console.timeEnd('mySlowFunction');
    //     }

    //     mySlowFunction(8);
    // }


};











