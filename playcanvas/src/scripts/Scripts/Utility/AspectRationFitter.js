var AspectRatioFitter = pc.createScript('aspectRatioFitter');

AspectRatioFitter.attributes.add('fitOnStart', {type: 'boolean', default: true});
AspectRatioFitter.attributes.add('autoAspect', {type: 'boolean', default: true});
AspectRatioFitter.attributes.add('aspect', {type: 'number'});
AspectRatioFitter.attributes.add('fitMode', {type: 'number', enum: [{'Fit': 0}, {'Fill': 1}]});
AspectRatioFitter.attributes.add('borderPercent', {type: 'number', default:1});

AspectRatioFitter.prototype.postInitialize = function() {
    if (this.fitOnStart) {
        this.fit();
    }
};

AspectRatioFitter.prototype.fit = function() {
    var targetWidth;
    var targetHeight;

    if (this.entity.parent.element !== undefined) {
        targetWidth = this.entity.parent.element.width * this.borderPercent;
        targetHeight = this.entity.parent.element.height * this.borderPercent;
    }
    else {
        targetWidth = this.app.graphicsDevice.width * this.borderPercent;
        targetHeight = this.app.graphicsDevice.height * this.borderPercent;
    }

    var aspect = this.autoAspect ? this.entity.element.texture.width / this.entity.element.texture.height : this.aspect;
    var targetAspect = targetWidth / targetHeight;
    
    var width = 0;
    var height = 0;
    
    if (this.fitMode === 0) {
        if (aspect > targetAspect) {
            width = targetWidth;
            height = targetWidth / aspect;
        }
        else {
            height = targetHeight;
            width = targetHeight * aspect;
        }
    }
    else {
        if (aspect < targetAspect) {
            width = targetWidth;
            height = targetWidth / aspect;
        }
        else {
            height = targetHeight;
            width = targetHeight * aspect;
        }
    }
    
    this.entity.element.width = width;
    this.entity.element.height = height;
};