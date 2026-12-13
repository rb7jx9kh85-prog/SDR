#import "RadioAudio.h"
#import <AudioToolbox/AudioToolbox.h>

enum { FramesPerBuffer = 512, BufferCount = 3, PendingFrames = 8192 };

@interface RadioAudio () {
    AudioQueueRef _queue;
    AudioQueueBufferRef _buffers[BufferCount];
    BOOL _started;
    double _rate;
    int16_t _pending[PendingFrames];
    NSUInteger _readIndex;
    NSUInteger _count;
}
- (OSStatus)enqueue:(AudioQueueBufferRef)buffer;
@end

// Audio Queue delivers this callback on the main run loop, where packets and
// controls are also handled. No locks or allocations are needed to refill it.
static void Refill(void *context, AudioQueueRef queue, AudioQueueBufferRef buffer) {
    RadioAudio *audio = (__bridge RadioAudio *)context;
    [audio enqueue:buffer];
}

@implementation RadioAudio
@synthesize volume = _volume;

- (void)setVolume:(float)volume {
    _volume = volume;
    if (_queue) AudioQueueSetParameter(_queue, kAudioQueueParam_Volume, volume);
}

- (BOOL)configureSampleRate:(double)rate {
    if (_queue && _rate == rate) return YES;
    [self stop];
    AudioStreamBasicDescription format = {0};
    format.mSampleRate = rate;
    format.mFormatID = kAudioFormatLinearPCM;
    format.mFormatFlags = kLinearPCMFormatFlagIsSignedInteger | kLinearPCMFormatFlagIsPacked;
    format.mBytesPerPacket = sizeof(int16_t);
    format.mFramesPerPacket = 1;
    format.mBytesPerFrame = sizeof(int16_t);
    format.mChannelsPerFrame = 1;
    format.mBitsPerChannel = 16;
    OSStatus result = AudioQueueNewOutput(&format, Refill, (__bridge void *)self,
                                          CFRunLoopGetMain(), kCFRunLoopCommonModes, 0, &_queue);
    if (result != noErr) return NO;
    for (NSUInteger i = 0; i < BufferCount; i++) {
        if (AudioQueueAllocateBuffer(_queue, FramesPerBuffer * sizeof(int16_t), &_buffers[i]) != noErr) {
            [self stop];
            return NO;
        }
    }
    _rate = rate;
    self.volume = _volume;
    return YES;
}

- (OSStatus)enqueue:(AudioQueueBufferRef)buffer {
    int16_t *samples = buffer->mAudioData;
    NSUInteger available = MIN(_count, FramesPerBuffer);
    for (NSUInteger i = 0; i < available; i++) {
        samples[i] = _pending[(_readIndex + i) % PendingFrames];
    }
    memset(samples + available, 0, (FramesPerBuffer - available) * sizeof(int16_t));
    _readIndex = (_readIndex + available) % PendingFrames;
    _count -= available;
    buffer->mAudioDataByteSize = FramesPerBuffer * sizeof(int16_t);
    return AudioQueueEnqueueBuffer(_queue, buffer, 0, NULL);
}

- (BOOL)playPacket:(NSData *)packet rssi:(double *)rssi error:(BOOL *)error {
    const uint8_t *bytes = packet.bytes;
    NSUInteger length = packet.length;
    if (!_queue || length < 12 || memcmp(bytes, "SND", 3) ||
        (bytes[3] & 0x18) || (length - 10) % 2) return NO;
    NSUInteger frames = (length - 10) / 2;
    if (frames > PendingFrames) return NO;
    if (_count + frames > PendingFrames) {
        NSUInteger drop = _count + frames - PendingFrames;
        _readIndex = (_readIndex + drop) % PendingFrames;
        _count -= drop;
    }
    BOOL littleEndian = (bytes[3] & 0x80) != 0;
    for (NSUInteger i = 0; i < frames; i++) {
        const uint8_t *sample = bytes + 10 + i * 2;
        uint16_t bits = littleEndian ? (sample[1] << 8) | sample[0] : (sample[0] << 8) | sample[1];
        _pending[(_readIndex + _count++) % PendingFrames] = (int16_t)bits;
    }
    if (!_started) {
        if (_count < (BufferCount + 1) * FramesPerBuffer) return NO;
        for (NSUInteger i = 0; i < BufferCount; i++) {
            if ([self enqueue:_buffers[i]] != noErr) {
                *error = YES;
                return NO;
            }
        }
        if (AudioQueueStart(_queue, NULL) != noErr) {
            *error = YES;
            return NO;
        }
        _started = YES;
    }
    *rssi = ((bytes[8] << 8) | bytes[9]) * 0.1 - 127;
    return YES;
}

- (void)stop {
    if (_queue) AudioQueueDispose(_queue, true);
    _queue = NULL;
    _started = NO;
    _readIndex = _count = 0;
}

- (void)dealloc {
    [self stop];
}
@end
