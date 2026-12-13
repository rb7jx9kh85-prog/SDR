#import <UIKit/UIKit.h>
#import <AVFoundation/AVFoundation.h>
#import "RadioAudio.h"
#import "SocketRocket/SRWebSocket.h"

@interface RadioController : UIViewController <UIWebViewDelegate, SRWebSocketDelegate>
@property (nonatomic, strong) UIWebView *radio;
@property (nonatomic, strong) NSURL *page;
@property (nonatomic, strong) RadioAudio *audio;
@property (nonatomic, strong) SRWebSocket *socket;
@property (nonatomic, strong) NSNumber *session;
@property (nonatomic, strong) SRWebSocket *waterfall;
@property (nonatomic, strong) NSNumber *waterfallSession;
@property (nonatomic) BOOL drainScheduled;
@property (nonatomic) BOOL audioActive;
@property (nonatomic, strong) NSURL *lastRecording;
@property (nonatomic) CFTimeInterval lastMeterUpdate;
- (void)stopForBackground;
@end

@implementation RadioController
- (void)loadView {
    self.audio = [[RadioAudio alloc] init];
    self.radio = [[UIWebView alloc] initWithFrame:[[UIScreen mainScreen] applicationFrame]];
    self.radio.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    self.radio.backgroundColor = [UIColor colorWithRed:.07 green:.15 blue:.26 alpha:1];
    self.radio.delegate = self;
    self.view = self.radio;
    self.page = [[NSBundle mainBundle] URLForResource:@"index" withExtension:@"html" subdirectory:@"web"];
    NSURL *nativePage = [NSURL URLWithString:[self.page.absoluteString stringByAppendingString:@"#ios"]];
    [self.radio loadRequest:[NSURLRequest requestWithURL:nativePage]];
}

- (BOOL)shouldAutorotate { return NO; }
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 90000
- (UIInterfaceOrientationMask)supportedInterfaceOrientations
#else
- (NSUInteger)supportedInterfaceOrientations
#endif
{ return UIInterfaceOrientationMaskPortrait; }

- (BOOL)webView:(UIWebView *)webView shouldStartLoadWithRequest:(NSURLRequest *)request
 navigationType:(UIWebViewNavigationType)type {
    NSURL *url = request.URL;
    if ([url.scheme isEqualToString:@"radiominuit"] && [url.host isEqualToString:@"commands"]) {
        if (!self.drainScheduled) {
            self.drainScheduled = YES;
            dispatch_async(dispatch_get_main_queue(), ^{ [self drainCommands]; });
        }
        return NO;
    }
    if (type == UIWebViewNavigationTypeLinkClicked && [url.scheme isEqualToString:@"https"] &&
        url.host.length && !url.user && !url.password) {
        [[UIApplication sharedApplication] openURL:url];
        return NO;
    }
    return url.isFileURL && [url.path isEqualToString:self.page.path];
}

- (void)emit:(NSString *)type fields:(NSDictionary *)fields {
    [self emit:type fields:fields session:self.session];
}

- (void)emit:(NSString *)type fields:(NSDictionary *)fields session:(NSNumber *)session {
    if (!session) return;
    NSMutableDictionary *event = [fields mutableCopy];
    event[@"id"] = session;
    event[@"type"] = type;
    NSData *data = [NSJSONSerialization dataWithJSONObject:event options:0 error:NULL];
    NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    json = [json stringByReplacingOccurrencesOfString:@"\u2028" withString:@"\\u2028"];
    json = [json stringByReplacingOccurrencesOfString:@"\u2029" withString:@"\\u2029"];
    [self.radio stringByEvaluatingJavaScriptFromString:
        [NSString stringWithFormat:@"window.RadioMinuitNative.event(%@)", json]];
}

- (void)closeWaterfall {
    self.waterfall.delegate = nil;
    [self.waterfall close];
    self.waterfall = nil;
    self.waterfallSession = nil;
}

- (void)recordState:(NSString *)status {
    [self emit:@"recording" fields:@{
        @"active": @(self.audio.isRecording), @"saved": @(self.lastRecording != nil),
        @"status": status
    } session:@0];
}

- (void)finishRecording {
    if (!self.audio.isRecording) return;
    NSURL *recording = [self.audio finishRecording];
    if (recording) self.lastRecording = recording;
    [self recordState:recording ? @"Enregistré en WAV." : @"Aucun WAV n’a été enregistré."];
}

- (void)closeReceiver {
    [self finishRecording];
    [self closeWaterfall];
    self.socket.delegate = nil;
    [self.socket close];
    self.socket = nil;
    self.session = nil;
    [self.audio stop];
    if (self.audioActive) {
        [[AVAudioSession sharedInstance] setActive:NO
                                       withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:NULL];
        self.audioActive = NO;
    }
}

- (void)fail:(NSString *)message {
    [self emit:@"error" fields:@{@"message": message}];
    [self closeReceiver];
}

- (void)stopForBackground {
    [self closeReceiver];
    [self.radio stringByEvaluatingJavaScriptFromString:
        @"if(window.RadioMinuitStop){window.RadioMinuitStop();window.RadioMinuitNative.drain();}"];
}

- (void)openReceiver:(NSString *)address session:(NSNumber *)session {
    NSURL *url = [NSURL URLWithString:address];
    BOOL waterfall = [url.path hasSuffix:@"/W/F"];
    if (waterfall) [self closeWaterfall];
    else [self closeReceiver];

    if ((![[url scheme] isEqualToString:@"ws"] && ![[url scheme] isEqualToString:@"wss"]) ||
        !url.host.length || url.user || url.password || url.query || url.fragment ||
        (!waterfall && ![url.path hasSuffix:@"/SND"])) {
        [self emit:@"error" fields:@{@"message": @"Adresse Kiwi invalide."} session:session];
        return;
    }
    SRWebSocket *connection = [[SRWebSocket alloc] initWithURL:url protocols:nil allowsUntrustedSSLCertificates:NO];
    if (waterfall) {
        self.waterfall = connection;
        self.waterfallSession = session;
    } else {
        self.socket = connection;
        self.session = session;
        self.lastMeterUpdate = 0;
        self.audio.volume = .65f;
    }
    connection.delegate = self;
    [connection setDelegateDispatchQueue:dispatch_get_main_queue()];
    [connection open];
}

- (void)drainCommands {
    self.drainScheduled = NO;
    NSString *raw = [self.radio stringByEvaluatingJavaScriptFromString:@"window.RadioMinuitNative.drain()"];
    if (!raw.length || [UIApplication sharedApplication].applicationState == UIApplicationStateBackground) return;
    id batch = [NSJSONSerialization JSONObjectWithData:[raw dataUsingEncoding:NSUTF8StringEncoding]
                                               options:0 error:NULL];
    if (![batch isKindOfClass:[NSArray class]]) return;
    for (id entry in batch) {
        if (![entry isKindOfClass:[NSDictionary class]]) continue;
        NSNumber *session = entry[@"id"];
        NSString *name = entry[@"name"];
        id value = entry[@"value"];
        if (![session isKindOfClass:[NSNumber class]] || ![name isKindOfClass:[NSString class]]) continue;
        if ([session isEqualToNumber:@0] && [name isEqualToString:@"shareRecording"]) {
            if (self.lastRecording && !self.presentedViewController) {
                UIActivityViewController *share = [[UIActivityViewController alloc] initWithActivityItems:@[self.lastRecording] applicationActivities:nil];
                [self presentViewController:share animated:YES completion:nil];
            }
        } else if ([name isEqualToString:@"open"] && [value isKindOfClass:[NSString class]]) {
            [self openReceiver:value session:session];
        } else if ([self.waterfallSession isEqualToNumber:session]) {
            if ([name isEqualToString:@"close"]) [self closeWaterfall];
            else if ([name isEqualToString:@"send"] && [value isKindOfClass:[NSString class]] &&
                     [value hasPrefix:@"SET "] && self.waterfall.readyState == SR_OPEN) {
                [self.waterfall send:value];
            }
        } else if ([self.session isEqualToNumber:session]) {
            if ([name isEqualToString:@"close"]) {
                [self closeReceiver];
            } else if ([name isEqualToString:@"send"] && [value isKindOfClass:[NSString class]] &&
                       [value hasPrefix:@"SET "] && self.socket.readyState == SR_OPEN) {
                [self.socket send:value];
            } else if ([name isEqualToString:@"record"]) {
                if (self.audio.isRecording) [self finishRecording];
                else [self recordState:[self.audio startRecording] ? @"Enregistrement en cours…" : @"Enregistrement impossible."];
            } else if ([name isEqualToString:@"volume"] && [value isKindOfClass:[NSNumber class]]) {
                self.audio.volume = MIN(1.0f, MAX(0.0f, [value floatValue]));
            } else if ([name isEqualToString:@"rate"] && [value isKindOfClass:[NSNumber class]]) {
                double rate = [value doubleValue];
                if (rate < 4000 || rate > 48000) continue;
                [self finishRecording];
                if (!self.audioActive) {
                    AVAudioSession *audioSession = [AVAudioSession sharedInstance];
                    self.audioActive = [audioSession setCategory:AVAudioSessionCategoryPlayback error:NULL] &&
                                       [audioSession setActive:YES error:NULL];
                }
                if (!self.audioActive || ![self.audio configureSampleRate:rate]) {
                    [self fail:@"Sortie audio indisponible."];
                }
            }
        }
    }
}

- (void)webSocketDidOpen:(SRWebSocket *)webSocket {
    if (webSocket == self.socket) [self emit:@"open" fields:@{}];
    else if (webSocket == self.waterfall) [self emit:@"open" fields:@{} session:self.waterfallSession];
}

- (void)webSocket:(SRWebSocket *)webSocket didReceiveMessage:(id)message {
    if (webSocket == self.waterfall) {
        NSNumber *session = self.waterfallSession;
        if ([message isKindOfClass:[NSString class]]) {
            if ([message hasPrefix:@"MSG"]) [self emit:@"message" fields:@{@"data": message} session:session];
        } else if ([message isKindOfClass:[NSData class]] && [message length] >= 3) {
            const uint8_t *bytes = [message bytes];
            if (memcmp(bytes, "MSG", 3) == 0) {
                NSString *text = [[NSString alloc] initWithData:message encoding:NSISOLatin1StringEncoding];
                if (text) [self emit:@"message" fields:@{@"data": text} session:session];
            } else if ([message length] == 1040 && memcmp(bytes, "W/F", 3) == 0) {
                static const char hex[] = "0123456789abcdef";
                char encoded[2048];
                for (NSUInteger i = 0; i < 1024; i++) {
                    encoded[2 * i] = hex[bytes[16 + i] >> 4];
                    encoded[2 * i + 1] = hex[bytes[16 + i] & 15];
                }
                NSString *line = [[NSString alloc] initWithBytes:encoded length:sizeof(encoded) encoding:NSASCIIStringEncoding];
                [self emit:@"row" fields:@{@"data": line} session:session];
            }
        }
        return;
    }
    if (webSocket != self.socket) return;
    if ([message isKindOfClass:[NSString class]]) {
        if ([message hasPrefix:@"MSG"]) [self emit:@"message" fields:@{@"data": message}];
        return;
    }
    if (![message isKindOfClass:[NSData class]] || [message length] < 3) return;
    const uint8_t *bytes = [message bytes];
    if (memcmp(bytes, "MSG", 3) == 0) {
        NSString *text = [[NSString alloc] initWithData:message encoding:NSISOLatin1StringEncoding];
        if (text) [self emit:@"message" fields:@{@"data": text}];
        return;
    }
    double rssi;
    BOOL error = NO;
    BOOL recording = self.audio.isRecording;
    BOOL playing = [self.audio playPacket:message rssi:&rssi error:&error];
    if (recording && !self.audio.isRecording) [self recordState:@"Écriture WAV interrompue."];
    if (playing) {
        CFTimeInterval now = CFAbsoluteTimeGetCurrent();
        if (now - self.lastMeterUpdate >= .16) {
            self.lastMeterUpdate = now;
            [self emit:@"audio" fields:@{@"rssi": @(rssi)}];
        }
    } else if (error) {
        [self fail:@"Impossible de démarrer la sortie audio."];
    }
}

- (void)webSocket:(SRWebSocket *)webSocket didFailWithError:(NSError *)error {
    if (webSocket == self.waterfall) {
        [self emit:@"error" fields:@{} session:self.waterfallSession];
        [self closeWaterfall];
    } else if (webSocket == self.socket) {
        [self fail:@"Connexion impossible. Essaie un autre Kiwi ou vérifie l’adresse et le TLS."];
    }
}

- (void)webSocket:(SRWebSocket *)webSocket didCloseWithCode:(NSInteger)code
           reason:(NSString *)reason wasClean:(BOOL)wasClean {
    if (webSocket == self.waterfall) {
        [self emit:@"close" fields:@{} session:self.waterfallSession];
        [self closeWaterfall];
        return;
    }
    if (webSocket != self.socket) return;
    [self emit:@"close" fields:@{}];
    [self closeReceiver];
}
@end

@interface RadioDelegate : UIResponder <UIApplicationDelegate>
@property (nonatomic, strong) UIWindow *window;
@end

@implementation RadioDelegate
- (BOOL)application:(UIApplication *)app didFinishLaunchingWithOptions:(NSDictionary *)options {
    self.window = [[UIWindow alloc] initWithFrame:[[UIScreen mainScreen] bounds]];
    self.window.rootViewController = [[RadioController alloc] init];
    [self.window makeKeyAndVisible];
    return YES;
}

- (void)applicationDidEnterBackground:(UIApplication *)application {
    RadioController *controller = (RadioController *)self.window.rootViewController;
    [controller stopForBackground];
}
@end

int main(int argc, char *argv[]) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([RadioDelegate class]));
    }
}
