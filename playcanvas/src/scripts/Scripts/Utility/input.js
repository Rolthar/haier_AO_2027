/*jshint esversion: 6 */
var Input = class Input
{
    static init()
    {
        Input.gesture = null;
       
        Input.onGestureStart = null;
        Input.onGestureMove = null;
        Input.onGestureFinish = null;
        
        if(pc.app.touch != null)
        {
            pc.app.touch.on(pc.EVENT_TOUCHSTART, (event) => {
                if(event.touches.length !== 1) return;
                Input.dragStart(event.touches[0].x, event.touches[0].y);
            });
            pc.app.touch.on(pc.EVENT_TOUCHMOVE, (event) => {
                if(event.touches.length !== 1) return;
                Input.dragMove(event.touches[0].x, event.touches[0].y);
            });
            pc.app.touch.on(pc.EVENT_TOUCHEND, (event) => {
                if(event.touches.length !== 0) return;
                Input.dragFinish();
            });
        }
        if(pc.app.mouse != null)
        {
            pc.app.mouse.on(pc.EVENT_MOUSEDOWN, (event) => {
                Input.dragStart(event.x, event.y);
            });
            pc.app.mouse.on(pc.EVENT_MOUSEMOVE, (event) => {
                Input.dragMove(event.x, event.y);
            });
            pc.app.mouse.on(pc.EVENT_MOUSEUP, (event) => {
                Input.dragFinish(event.x, event.y);
            });
        }
        
    }
    
    static dragStart(x, y)
    {
        Input.getDeviceRez();
        // center
        x -= Input.deviceWidth * 0.5;
        y -= Input.deviceHeight * 0.5;
        
        Input.gesture = {};
        Input.gesture.start = new pc.Vec2(0, 0);
        Input.gesture.startNormalized = new pc.Vec2(0, 0);
        Input.gesture.end = new pc.Vec2(0, 0);
        Input.gesture.endNormalized = new pc.Vec2(0, 0);
        Input.gesture.dir = new pc.Vec2(0, 0);
        Input.gesture.dirNormalized = new pc.Vec2(0, 0);

        Input.gesture.start.set(x, y);
        Input.normalizeVec2(Input.gesture.startNormalized, Input.gesture.start);
        Input.gesture.end.set(x, y);
        Input.normalizeVec2(Input.gesture.endNormalized, Input.gesture.end);
        Input.gesture.dir.set(0, 0);
        Input.normalizeVec2(Input.gesture.dirNormalized, Input.gesture.dir);
        
        if(Input.onGestureStart != null)
            Input.onGestureStart(Input.gesture);
    }
    
    static dragMove(x, y)
    {
        Input.getDeviceRez();
        //CubGame.instance.debugText.text = "Foobar";
        // CubGame.instance.debugText.text = "Foo\n"+JSON.stringify([x, y, Input.deviceWidth, Input.deviceHeight]);
        // console.log(CubGame.instance.debugText.text);
        
        if(x < -1 || x > Input.deviceWidth
            || y < -1 || y > Input.deviceHeight)
        {
            // dragged offscreen
            //console.log("out of bounds");
            Input.dragFinish();
            return;
        }
        
        
        // center
        x -= Input.deviceWidth * 0.5;
        y -= Input.deviceHeight * 0.5;
        
        if(Input.gesture == null)
            return;
        
        Input.gesture.end.set(x, y);
        Input.normalizeVec2(Input.gesture.endNormalized, Input.gesture.end);
        
        Input.gesture.dir.sub2(Input.gesture.start, Input.gesture.end);
        Input.normalizeVec2(Input.gesture.dirNormalized, Input.gesture.dir);
        
        if(Input.onGestureMove != null)
            Input.onGestureMove(Input.gesture);
    }
    
    static dragFinish()
    {
        if(Input.gesture == null)
            return;
        
        if(Input.onGestureFinish != null)
            Input.onGestureFinish(Input.gesture);
        
        Input.gesture = null;
    }
    
    static normalizeVec2(target, src)
    {
        Input.getDeviceRez();
        target.set(src.x / Input.deviceHeight, src.y / Input.deviceHeight);
    }
    
    static getDeviceRez()
    {
        var canvas = document.querySelector("canvas");
        // Input.deviceWidth = pc.app.graphicsDevice.width;
        // Input.deviceHeight = pc.app.graphicsDevice.height;
        Input.deviceWidth = canvas.offsetWidth;
        Input.deviceHeight = canvas.offsetHeight;
    }
};

window.Input = Input;