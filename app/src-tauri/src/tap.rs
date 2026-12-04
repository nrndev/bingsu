//! Recording what the Mac plays, whatever the output: a global stereo tap of every process except Bingsu,
//! read through a private aggregate device. Unlike cpal's tap, it isn't tied to one output device, so it
//! works with AirPods and USB headsets and survives switching output mid-call (Yogurt #23). Adapted from
//! cpal 0.18's `host/coreaudio/macos/loopback.rs` (MIT or Apache-2.0). macOS 14.2 or later, and macOS
//! asks once to "record system audio".

use std::ffi::{CStr, c_void};
use std::ptr::NonNull;

use objc2::AnyThread;
use objc2::rc::Retained;
use objc2_core_audio::{
    AudioHardwareCreateAggregateDevice, AudioHardwareCreateProcessTap, AudioHardwareDestroyAggregateDevice,
    AudioHardwareDestroyProcessTap, AudioObjectGetPropertyData, AudioObjectID, AudioObjectPropertyAddress, CATapDescription,
    CATapMuteBehavior, kAudioAggregateDeviceNameKey, kAudioAggregateDeviceTapAutoStartKey, kAudioAggregateDeviceTapListKey,
    kAudioAggregateDeviceUIDKey, kAudioEndPointDeviceIsPrivateKey, kAudioHardwarePropertyTranslatePIDToProcessObject,
    kAudioObjectPropertyElementMain, kAudioObjectPropertyScopeGlobal, kAudioObjectSystemObject, kAudioSubTapDriftCompensationKey,
    kAudioSubTapUIDKey,
};
use objc2_core_foundation::{
    CFArray, CFDictionary, CFMutableDictionary, CFRetained, CFString, kCFAllocatorDefault, kCFTypeArrayCallBacks,
    kCFTypeDictionaryKeyCallBacks, kCFTypeDictionaryValueCallBacks,
};
use objc2_foundation::{NSArray, NSNumber, NSString};

/// The tap and its aggregate device; both are removed when this is dropped.
pub struct CallTap {
    tap: AudioObjectID,
    aggregate: AudioObjectID,
    /// The aggregate device's name, to open it as an input through cpal.
    pub name: String,
}

impl CallTap {
    pub fn new() -> Result<Self, String> {
        if crate::calls::on_mic().is_none() {
            return Err("Recording the computer's sound needs macOS 14.2 or later.".into());
        }
        let pid = std::process::id();
        // Bingsu's own sound (Read aloud) stays out of the call's side.
        let own: Vec<Retained<NSNumber>> = own_process_object().map(NSNumber::new_u32).into_iter().collect();
        let exclude = NSArray::from_retained_slice(&own);
        // SAFETY: plain Objective-C calls on a freshly allocated description.
        let desc = unsafe { CATapDescription::initStereoGlobalTapButExcludeProcesses(CATapDescription::alloc(), &exclude) };
        unsafe {
            desc.setMuteBehavior(CATapMuteBehavior::Unmuted); // you still hear the call
            desc.setName(&NSString::from_str(&format!("Bingsu call audio {pid}")));
            desc.setPrivate(true);
        }
        let mut tap: AudioObjectID = 0;
        let status = unsafe { AudioHardwareCreateProcessTap(Some(&desc), &mut tap) };
        if status != 0 {
            return Err(format!("Can't record the computer's sound (Core Audio {status})."));
        }
        let uid = unsafe { desc.UUID().UUIDString() };
        let name = format!("Bingsu call audio {pid}");
        let props = aggregate_properties(uid, &format!("app.bingsu.callaudio.{pid}"), &name);
        let mut aggregate: AudioObjectID = 0;
        let status = unsafe { AudioHardwareCreateAggregateDevice(&props, NonNull::from(&mut aggregate)) };
        if status != 0 {
            unsafe { AudioHardwareDestroyProcessTap(tap) };
            return Err(format!("Can't record the computer's sound (Core Audio {status})."));
        }
        Ok(Self { tap, aggregate, name })
    }
}

impl Drop for CallTap {
    fn drop(&mut self) {
        // SAFETY: both ids were created above and are destroyed once.
        unsafe {
            AudioHardwareDestroyAggregateDevice(self.aggregate);
            AudioHardwareDestroyProcessTap(self.tap);
        }
    }
}

/// Bingsu's own Core Audio process object, if it has one yet.
fn own_process_object() -> Option<u32> {
    let mut address = AudioObjectPropertyAddress {
        mSelector: kAudioHardwarePropertyTranslatePIDToProcessObject,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain,
    };
    let pid = std::process::id() as i32;
    let (mut object, mut size) = (0 as AudioObjectID, std::mem::size_of::<AudioObjectID>() as u32);
    // SAFETY: the qualifier is our PID; Core Audio writes one AudioObjectID.
    let status = unsafe {
        AudioObjectGetPropertyData(
            kAudioObjectSystemObject as AudioObjectID,
            NonNull::from(&mut address),
            std::mem::size_of::<i32>() as u32,
            (&pid as *const i32).cast(),
            NonNull::from(&mut size),
            NonNull::from(&mut object).cast(),
        )
    };
    (status == 0 && object != 0).then_some(object)
}

fn cf(key: &'static CStr) -> CFRetained<CFString> {
    // SAFETY: Core Audio's keys are static UTF-8 C strings.
    unsafe { CFString::with_c_string(kCFAllocatorDefault, key.as_ptr(), 0x0800_0100) }.expect("a Core Audio key")
}

/// The private aggregate device that carries the tap: cpal's `create_audio_aggregate_device_properties`.
fn aggregate_properties(tap_uid: Retained<NSString>, uid: &str, name: &str) -> CFRetained<CFDictionary> {
    let yes = NSNumber::new_bool(true);
    let set = |dict: &CFMutableDictionary, key: &CFString, value: *const c_void| unsafe {
        CFMutableDictionary::set_value(Some(dict), (key as *const CFString).cast(), value);
    };
    // SAFETY: CoreFoundation containers with the standard callbacks, filled with live objects.
    unsafe {
        let tap = CFMutableDictionary::new(kCFAllocatorDefault, 2, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks).unwrap();
        set(&tap, &cf(kAudioSubTapUIDKey), (&*tap_uid as *const NSString).cast());
        set(&tap, &cf(kAudioSubTapDriftCompensationKey), (&*yes as *const NSNumber).cast());
        let list = [tap];
        let taps = CFArray::new(kCFAllocatorDefault, list.as_ptr() as *mut *const c_void, list.len() as _, &kCFTypeArrayCallBacks).unwrap();
        let dict = CFMutableDictionary::new(kCFAllocatorDefault, 5, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks).unwrap();
        set(&dict, &cf(kAudioAggregateDeviceNameKey), (&*CFString::from_str(name) as *const CFString).cast());
        set(&dict, &cf(kAudioAggregateDeviceUIDKey), (&*CFString::from_str(uid) as *const CFString).cast());
        set(&dict, &cf(kAudioAggregateDeviceTapListKey), (&*taps as *const CFArray).cast());
        set(&dict, &cf(kAudioAggregateDeviceTapAutoStartKey), (&*yes as *const NSNumber).cast());
        set(&dict, &cf(kAudioEndPointDeviceIsPrivateKey), (&*yes as *const NSNumber).cast());
        CFRetained::cast_unchecked::<CFDictionary>(dict)
    }
}
