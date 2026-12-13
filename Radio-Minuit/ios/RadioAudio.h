#import <Foundation/Foundation.h>

@interface RadioAudio : NSObject
@property (nonatomic) float volume;
- (BOOL)configureSampleRate:(double)rate;
- (BOOL)playPacket:(NSData *)packet rssi:(double *)rssi error:(BOOL *)error;
- (void)stop;
@end
