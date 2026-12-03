var MapTransforms = pc.createScript('mapTransforms');

MapTransforms.attributes.add('Value', {
type: 'json',
schema:
    [
        {
            name: 'fromMin',
            title: 'From Min',
            type: 'number',
            default: 0,
            description: 'The minimum value you want to map from',
        },
        {
            name: 'fromMax',
            title: 'From Max',
            type: 'number',
            default: 1,
            description: 'The maximum value you want to map from',
        },
        {
            name: 'toMin',
            title: 'To Min',
            type: 'number',
            default: 0,
            description: 'The minimum value you want to map to',
        },
        {
            name: 'toMax',
            title: 'To Max',
            type: 'number',
            default: 1,
            description: 'The maximum value you want to map to',
        },
    ]
});
MapTransforms.attributes.add('Target', {
type: 'json',
schema:
    [
        {
            name: 'entity',
            title: 'Entity',
            type: 'entity',
            description: 'The entities with values that will be changed',
        },
        {
            name: 'transform',
            type: 'string',
            title: 'Transform',
            default: 'position',
            description: 'The transform you want mapped',
            enum: [
                { 'Position': 'position'},
                { 'Rotation': 'rotation'},
                { 'Scale': 'scale'}
            ]
        },
        {
            name: 'value',
            type: 'string',
            title: 'Value',
            default: 'x',
            description: 'The value that will be mapped',
            enum: [
                { 'X': 'x'},
                { 'Y': 'y'},
                { 'Z': 'z'},
                { 'All': 'all'}
            ]
        },
    ]
});
MapTransforms.attributes.add('To', {
type: 'json',
schema:
    [
        {
            name: 'entity',
            title: 'Entity',
            type: 'entity',
            description: 'The entity with the value whos tranform will be used to to create the desired value',
        },
                {
            name: 'transform',
            type: 'string',
            title: 'Transform',
            default: 'position',
            description: 'The transform you want to map to',
            enum: [
                { 'Position': 'position'},
                { 'Rotation': 'rotation'},
                { 'Scale': 'scale'}
            ]
        },
        {
            name: 'value',
            type: 'string',
            title: 'Value',
            default: 'x',
            description: 'The value that will be mapped to',
            enum: [
                { 'X': 'x'},
                { 'Y': 'y'},
                { 'Z': 'z'}
            ]
        },
    ]
});


var _mappedValue;
var _getTransform;
var _setTransform;
var _mapTransform;
var _remap;
var _output;
// initialize code called once per entity
MapTransforms.prototype.initialize = function() {
    if(this.Target.transform == 'position')
    {
        _getTransform = this.Target.entity.getLocalPosition();
        _setTransform = this.Target.entity.setLocalPosition;
    }
    if(this.Target.transform == 'rotation')
    {
        _getTransform = this.Target.entity.getLocalEulerAngles();
        _setTransform = this.Target.entity.setLocalEulerAngles;
    }
    if(this.Target.transform == 'scale')
    {
        _getTransform = this.Target.entity.getLocalScale();
        _setTransform = this.Target.entity.setLocalScale;
    }



    _remap = this.Value;
};

MapTransforms.prototype.getTransforms = function(vec){
    if(this.To.value == 'x'){_mappedValue = vec.x;}
    if(this.To.value == 'y'){_mappedValue = vec.y;}
    if(this.To.value == 'z'){_mappedValue = vec.z;}
};

// update code called every frame
MapTransforms.prototype.update = function(dt) {
    if(this.To.transform == 'position'){this.getTransforms(this.To.entity.getLocalPosition());}
    if(this.To.transform == 'rotation'){this.getTransforms(this.To.entity.getLocalEulerAngles());}
    if(this.To.transform == 'scale'){this.getTransforms(this.To.entity.getLocalScale());}
    // if(this.To.value == 'x'){_mappedValue =_mapTransform.x;}
    // if(this.To.value == 'y'){_mappedValue =_mapTransform.y;}
    // if(this.To.value == 'z'){_mappedValue =_mapTransform.z;}

    var remappedValue = mapRange(_mappedValue, _remap.fromMin, _remap.fromMax, _remap.toMin, _remap.toMax);

    if(this.Target.value != 'all')
    {
        if(this.Target.value == 'x')
        {
            _output = new pc.Vec3(remappedValue,_getTransform.y,_getTransform.z);
            this.setTransform(_output);
        }
        if(this.Target.value == 'y')
        {
            _output = new pc.Vec3(_getTransform.x,remappedValue,_getTransform.z);
            this.setTransform(_output);

        }
        if(this.Target.value == 'z')
        {
            _output = new pc.Vec3(_getTransform.x,_getTransform.y,remappedValue);
            this.setTransform(_output);
        }
    }
    else
    {
        _output = new pc.Vec3(remappedValue,remappedValue,remappedValue);
        this.setTransform(_output);
    }
};

MapTransforms.prototype.setTransform = function(vec){
    if(this.Target.transform == 'position')
    {
        this.Target.entity.setLocalPosition(vec);
    }
    if(this.Target.transform == 'rotation')
    {
        this.Target.entity.setLocalEulerAngles(vec);
    }
    if(this.Target.transform == 'scale')
    {
        this.Target.entity.setLocalScale(vec);
    }
};

MapTransforms.prototype.mapRange = function (value, low1, high1, low2, high2) {
    return low2 + (high2 - low2) * (value - low1) / (high1 - low1);
};

// swap method called for script hot-reloading
// inherit your script state here
// MapTransforms.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/