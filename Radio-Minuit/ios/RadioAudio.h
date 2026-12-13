#import <Foundation/Foundation.h>

@interface RadioAudio : NSObject
@property (nonatomic) float volume;
- (BOOL)configureSampleRate:(double)rate;
- (BOOL)playPacket:(NSData *)packet rssi:(double *)rssi error:(BOOL *)error;
@property (nonatomic, readonly, getter=isRecording) BOOL recording;
- (BOOL)startRecording;
- (NSURL *)finishRecording;
- (void)stop;
@end
