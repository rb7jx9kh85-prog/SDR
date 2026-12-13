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
@property (nonatomic) BOOL drainScheduled;
@property (nonatomic) BOOL audioActive;
@property (nonatomic) CFTimeInterval lastMeterUpdate;
- (void)stopForBackground;
@end

@implementation RadioController
- (void)loadView {
    self.audio = [[RadioAudio alloc] init];
    self.radio = [[UIWebView alloc] initWithFrame:[[UIScreen mainScreen] applicationFrame]];
    self.radio.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    self.radio.backgroundColor = [UIColor colorWithRed:.10 green:.08 blue:.07 alpha:1];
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
    return url.isFileURL && [url.path isEqualToString:self.page.path];
}

- (void)emit:(NSString *)type fields:(NSDictionary *)fields {
    if (!self.session) return;
    NSMutableDictionary *event = [fields mutableCopy];
    event[@"id"] = self.session;
    event[@"type"] = type;
    NSData *data = [NSJSONSerialization dataWithJSONObject:event options:0 error:NULL];
    NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    json = [json stringByReplacingOccurrencesOfString:@"\u2028" withString:@"\\u2028"];
    json = [json stringByReplacingOccurrencesOfString:@"\u2029" withString:@"\\u2029"];
    [self.radio stringByEvaluatingJavaScriptFromString:
        [NSString stringWithFormat:@"window.RadioMinuitNative.event(%@)", json]];
}

- (void)closeReceiver {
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
    [self closeReceiver];
    self.session = session;
    self.lastMeterUpdate = 0;
    self.audio.volume = .65f;
    NSURL *url = [NSURL URLWithString:address];
    if ((![[url scheme] isEqualToString:@"ws"] && ![[url scheme] isEqualToString:@"wss"]) ||
        !url.host.length || url.user || url.password || url.query || url.fragment ||
        ![url.path hasSuffix:@"/SND"]) {
        [self fail:@"Adresse Kiwi invalide."];
        return;
    }
    self.socket = [[SRWebSocket alloc] initWithURL:url protocols:nil allowsUntrustedSSLCertificates:NO];
    self.socket.delegate = self;
    [self.socket setDelegateDispatchQueue:dispatch_get_main_queue()];
    [self.socket open];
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
        if ([name isEqualToString:@"open"] && [value isKindOfClass:[NSString class]]) {
            [self openReceiver:value session:session];
        } else if ([self.session isEqualToNumber:session]) {
            if ([name isEqualToString:@"close"]) {
                [self closeReceiver];
            } else if ([name isEqualToString:@"send"] && [value isKindOfClass:[NSString class]] &&
                       [value hasPrefix:@"SET "] && self.socket.readyState == SR_OPEN) {
                [self.socket send:value];
            } else if ([name isEqualToString:@"volume"] && [value isKindOfClass:[NSNumber class]]) {
                self.audio.volume = MIN(1.0f, MAX(0.0f, [value floatValue]));
            } else if ([name isEqualToString:@"rate"] && [value isKindOfClass:[NSNumber class]]) {
                double rate = [value doubleValue];
                if (rate < 4000 || rate > 48000) continue;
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
}

- (void)webSocket:(SRWebSocket *)webSocket didReceiveMessage:(id)message {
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
    if ([self.audio playPacket:message rssi:&rssi error:&error]) {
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
    if (webSocket == self.socket) {
        [self fail:@"Connexion impossible. Essaie un autre Kiwi ou vérifie l’adresse et le TLS."];
    }
}

- (void)webSocket:(SRWebSocket *)webSocket didCloseWithCode:(NSInteger)code
           reason:(NSString *)reason wasClean:(BOOL)wasClean {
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
