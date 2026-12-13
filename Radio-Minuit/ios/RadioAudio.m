#import "RadioAudio.h"
#import <AudioToolbox/AudioToolbox.h>
#include <stdio.h>

enum { FramesPerBuffer = 512, BufferCount = 3, PendingFrames = 8192 };

@interface RadioAudio () {
    AudioQueueRef _queue;
    AudioQueueBufferRef _buffers[BufferCount];
    BOOL _started;
    double _rate;
    int16_t _pending[PendingFrames];
    NSUInteger _readIndex;
    NSUInteger _count;
    FILE *_recordingFile;
    NSString *_partialPath;
    uint32_t _recordedBytes;
    uint32_t _recordingRate;
}
- (OSStatus)enqueue:(AudioQueueBufferRef)buffer;
@end

// Audio Queue delivers this callback on the main run loop, where packets and
// controls are also handled. No locks or allocations are needed to refill it.
static void Refill(void *context, AudioQueueRef queue, AudioQueueBufferRef buffer) {
    RadioAudio *audio = (__bridge RadioAudio *)context;
    [audio enqueue:buffer];
}

static void WriteLE16(uint8_t *out, uint16_t value) {
    out[0] = value;
    out[1] = value >> 8;
}

static void WriteLE32(uint8_t *out, uint32_t value) {
    WriteLE16(out, value);
    WriteLE16(out + 2, value >> 16);
}

static void WaveHeader(uint8_t *out, uint32_t rate, uint32_t bytes) {
    memcpy(out, "RIFF", 4);
    WriteLE32(out + 4, 36 + bytes);
    memcpy(out + 8, "WAVEfmt ", 8);
    WriteLE32(out + 16, 16);
    WriteLE16(out + 20, 1);  // linear PCM
    WriteLE16(out + 22, 1);  // mono
    WriteLE32(out + 24, rate);
    WriteLE32(out + 28, rate * 2);
    WriteLE16(out + 32, 2);
    WriteLE16(out + 34, 16);
    memcpy(out + 36, "data", 4);
    WriteLE32(out + 40, bytes);
}

@implementation RadioAudio
@synthesize volume = _volume;

- (BOOL)isRecording { return _recordingFile != NULL; }

- (BOOL)startRecording {
    if (self.recording || !_started) return NO;
    NSFileManager *manager = [NSFileManager defaultManager];
    NSArray *paths = NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask, YES);
    NSString *documents = paths.count ? paths[0] : nil;
    NSString *folder = [documents stringByAppendingPathComponent:@"Radio Minuit"];
    if (!folder || ![manager createDirectoryAtPath:folder withIntermediateDirectories:YES attributes:nil error:NULL]) return NO;
    NSDateFormatter *format = [[NSDateFormatter alloc] init];
    format.locale = [[NSLocale alloc] initWithLocaleIdentifier:@"en_US_POSIX"];
    format.dateFormat = @"yyyyMMdd-HHmmss-SSS";
    NSString *name = [NSString stringWithFormat:@"RadioMinuit-%@.wav.part", [format stringFromDate:[NSDate date]]];
    _partialPath = [folder stringByAppendingPathComponent:name];
    _recordingFile = fopen(_partialPath.fileSystemRepresentation, "wb");
    _recordedBytes = 0;
    _recordingRate = (uint32_t)round(_rate);
    uint8_t header[44];
    WaveHeader(header, _recordingRate, 0);
    if (!_recordingFile || fwrite(header, 1, sizeof(header), _recordingFile) != sizeof(header)) {
        [self discardRecording];
        return NO;
    }
    return YES;
}

- (void)discardRecording {
    if (_recordingFile) fclose(_recordingFile);
    _recordingFile = NULL;
    if (_partialPath) [[NSFileManager defaultManager] removeItemAtPath:_partialPath error:NULL];
    _partialPath = nil;
}

- (NSURL *)finishRecording {
    if (!_recordingFile) return nil;
    uint8_t header[44];
    WaveHeader(header, _recordingRate, _recordedBytes);
    BOOL valid = _recordedBytes && fseek(_recordingFile, 0, SEEK_SET) == 0 &&
                 fwrite(header, 1, sizeof(header), _recordingFile) == sizeof(header);
    if (fclose(_recordingFile) != 0) valid = NO;
    _recordingFile = NULL;
    if (!valid) { [self discardRecording]; return nil; }
    NSString *path = [_partialPath stringByDeletingPathExtension];
    if (![[NSFileManager defaultManager] moveItemAtPath:_partialPath toPath:path error:NULL]) {
        [self discardRecording];
        return nil;
    }
    _partialPath = nil;
    return [NSURL fileURLWithPath:path];
}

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
    NSUInteger end = (_readIndex + _count) % PendingFrames;
    for (NSUInteger i = 0; i < frames; i++) {
        const uint8_t *sample = bytes + 10 + i * 2;
        uint16_t bits = littleEndian ? (sample[1] << 8) | sample[0] : (sample[0] << 8) | sample[1];
        _pending[(_readIndex + _count++) % PendingFrames] = (int16_t)bits;
    }
    if (_recordingFile) {
        NSUInteger contiguous = MIN(frames, PendingFrames - end);
        if (frames * sizeof(int16_t) > UINT32_MAX - 36 - _recordedBytes ||
            fwrite(_pending + end, sizeof(int16_t), contiguous, _recordingFile) != contiguous ||
            fwrite(_pending, sizeof(int16_t), frames - contiguous, _recordingFile) != frames - contiguous) {
            [self discardRecording];
        } else {
            _recordedBytes += frames * sizeof(int16_t);
        }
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
    [self finishRecording];
    [self stop];
}
@end
