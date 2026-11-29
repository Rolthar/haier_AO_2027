// Reads the L-TEK dance pad (a generic USB HID joystick) with Input System callbacks, so every
// press is seen with its own timestamp even when press and release fall inside one frame. The
// arrow keys do the same for development without the pad.
using System;
using UnityEngine;
using UnityEngine.InputSystem;

namespace Rootech.Rally.Unity
{
    [DisallowMultipleComponent]
    public sealed class DancePadInput : MonoBehaviour
    {
        /// <summary>Panel numbers, as StepCounter sees them.</summary>
        public const int Left = 0, Down = 1, Up = 2, Right = 3;

        [Tooltip("Input System binding for each panel: left, down, up, right. The pad's first HID button " +
                 "is 'trigger', the rest 'button2', 'button3'... Check the real numbers in Window > " +
                 "Analysis > Input Debugger on day one.")]
        [SerializeField] private string[] panelBindings =
        {
            "<Joystick>/trigger", "<Joystick>/button2", "<Joystick>/button3", "<Joystick>/button4",
        };

        [Tooltip("Arrow keys act as the four panels (development; leave on, it does no harm).")]
        [SerializeField] private bool keyboard = true;

        private InputAction[] _actions;

        /// <summary>
        /// A fresh press of a panel (0 left, 1 down, 2 up, 3 right), with the event's own time in
        /// seconds on the <c>Time.realtimeSinceStartupAsDouble</c> clock. Raised on the main thread.
        /// </summary>
        public event Action<int, double> OnPanelPressed;

        /// <summary>The pad was plugged in (true) or unplugged (false).</summary>
        public event Action<bool> OnPadConnectedChanged;

        public bool PadConnected { get; private set; }

        private static readonly string[] Keys =
        {
            "<Keyboard>/leftArrow", "<Keyboard>/downArrow", "<Keyboard>/upArrow", "<Keyboard>/rightArrow",
        };

        private void Awake()
        {
            // A stray Windows popup that takes focus must not freeze the pad.
            Application.runInBackground = true;
            InputSystem.settings.backgroundBehavior = InputSettings.BackgroundBehavior.IgnoreFocus;
#if UNITY_EDITOR
            InputSystem.settings.editorInputBehaviorInPlayMode =
                InputSettings.EditorInputBehaviorInPlayMode.AllDeviceInputAlwaysGoesToGameView;
#endif

            _actions = new InputAction[4];
            for (int panel = 0; panel < 4; panel++)
            {
                var action = new InputAction("panel" + panel, InputActionType.Button);
                if (panel < panelBindings.Length && !string.IsNullOrEmpty(panelBindings[panel]))
                {
                    action.AddBinding(panelBindings[panel]);
                }
                if (keyboard) action.AddBinding(Keys[panel]);
                int captured = panel;
                // A Button action is performed once per press, never while held.
                action.performed += ctx => OnPanelPressed?.Invoke(captured, ctx.time);
                _actions[panel] = action;
            }
            PadConnected = Joystick.all.Count > 0;
        }

        private void OnEnable()
        {
            foreach (var action in _actions) action.Enable();
            InputSystem.onDeviceChange += OnDeviceChange;
        }

        private void OnDisable()
        {
            InputSystem.onDeviceChange -= OnDeviceChange;
            foreach (var action in _actions) action.Disable();
        }

        private void OnDestroy()
        {
            foreach (var action in _actions) action.Dispose();
        }

        private void OnDeviceChange(InputDevice device, InputDeviceChange change)
        {
            if (!(device is Joystick)) return;
            bool connected = Joystick.all.Count > 0;
            if (connected == PadConnected) return;
            PadConnected = connected;
            Debug.Log(connected ? "[Pad] connected: " + device.description : "[Pad] disconnected");
            OnPadConnectedChanged?.Invoke(connected);
        }
    }
}
