/* SPDX-License-Identifier: GPL-3.0-or-later */
#import <Cocoa/Cocoa.h>
#import <Foundation/Foundation.h>
#include <stdio.h>

static void emitJSON(NSDictionary *dict) {
  @autoreleasepool {
    NSError *err = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:dict options:0 error:&err];
    if (!data || err) return;
    fwrite(data.bytes, 1, data.length, stdout);
    fputc('\n', stdout);
    fflush(stdout);
  }
}

@interface CibypTrayDelegate : NSObject <NSApplicationDelegate>
@property (nonatomic, strong) NSStatusItem *statusItem;
@property (nonatomic, strong) NSMenu *menu;
@property (nonatomic, strong) NSMenuItem *openGuiItem;
@property (nonatomic, strong) NSMenuItem *openWebUiItem;
@property (nonatomic, strong) NSMenuItem *voiceWakeItem;
@property (nonatomic, strong) NSMenuItem *resetCssItem;
@property (nonatomic, strong) NSMenuItem *quitItem;
@property (nonatomic, copy) NSString *iconPath;
@end

@implementation CibypTrayDelegate

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
  (void)notification;
  [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];

  self.statusItem = [[NSStatusBar systemStatusBar] statusItemWithLength:NSVariableStatusItemLength];
  NSStatusBarButton *button = self.statusItem.button;
  BOOL loaded = NO;
  if (self.iconPath.length > 0 && [[NSFileManager defaultManager] fileExistsAtPath:self.iconPath]) {
    NSImage *image = [[NSImage alloc] initWithContentsOfFile:self.iconPath];
    if (image) {
      [image setTemplate:YES];
      [image setSize:NSMakeSize(18.0, 18.0)];
      button.image = image;
      loaded = YES;
    }
  }
  if (!loaded) {
    button.title = @"CIBYP";
  }
  button.toolTip = @"Could I Be Your Partner";

  self.menu = [[NSMenu alloc] initWithTitle:@"CIBYP"];
  self.menu.autoenablesItems = NO;

  self.openGuiItem = [[NSMenuItem alloc] initWithTitle:@"" action:@selector(onOpenGui:) keyEquivalent:@""];
  self.openGuiItem.target = self;

  self.openWebUiItem = [[NSMenuItem alloc] initWithTitle:@"" action:@selector(onOpenWebUi:) keyEquivalent:@""];
  self.openWebUiItem.target = self;
  self.openWebUiItem.enabled = NO;

  self.voiceWakeItem = [[NSMenuItem alloc] initWithTitle:@"" action:@selector(onToggleVoice:) keyEquivalent:@""];
  self.voiceWakeItem.target = self;

  self.resetCssItem = [[NSMenuItem alloc] initWithTitle:@"" action:@selector(onResetCss:) keyEquivalent:@""];
  self.resetCssItem.target = self;

  self.quitItem = [[NSMenuItem alloc] initWithTitle:@"" action:@selector(onQuit:) keyEquivalent:@""];
  self.quitItem.target = self;

  [self.menu addItem:self.openGuiItem];
  [self.menu addItem:self.openWebUiItem];
  [self.menu addItem:self.voiceWakeItem];
  [self.menu addItem:self.resetCssItem];
  [self.menu addItem:[NSMenuItem separatorItem]];
  [self.menu addItem:self.quitItem];

  self.statusItem.menu = self.menu;
  emitJSON(@{ @"event": @"ready" });

  __weak typeof(self) weakSelf = self;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
    char buf[16384];
    while (fgets(buf, sizeof(buf), stdin) != NULL) {
      @autoreleasepool {
        size_t len = strlen(buf);
        while (len > 0 && (buf[len - 1] == '\n' || buf[len - 1] == '\r')) buf[--len] = '\0';
        if (len == 0) continue;
        NSData *lineData = [NSData dataWithBytes:buf length:len];
        id parsed = [NSJSONSerialization JSONObjectWithData:lineData options:0 error:nil];
        if (![parsed isKindOfClass:[NSDictionary class]]) continue;
        NSDictionary *cmd = (NSDictionary *)parsed;
        NSString *op = [cmd[@"op"] isKindOfClass:[NSString class]] ? cmd[@"op"] : @"";
        if ([op isEqualToString:@"quit"]) {
          break;
        }
        if ([op isEqualToString:@"menu"]) {
          dispatch_async(dispatch_get_main_queue(), ^{
            __strong typeof(weakSelf) strongSelf = weakSelf;
            if (!strongSelf) return;
            [strongSelf applyMenu:cmd];
          });
        }
      }
    }
    dispatch_async(dispatch_get_main_queue(), ^{
      [NSApp terminate:nil];
    });
  });
}

- (void)applyMenu:(NSDictionary *)cmd {
  NSString *tooltip = [cmd[@"tooltip"] isKindOfClass:[NSString class]] ? cmd[@"tooltip"] : nil;
  if (tooltip.length > 0) {
    self.statusItem.button.toolTip = tooltip;
  }
  self.openWebUiItem.enabled = [cmd[@"webuiRunning"] boolValue];
  self.voiceWakeItem.state = [cmd[@"voiceWakeEnabled"] boolValue]
    ? NSControlStateValueOn
    : NSControlStateValueOff;
  NSDictionary *labels = [cmd[@"labels"] isKindOfClass:[NSDictionary class]] ? cmd[@"labels"] : nil;
  if (labels) {
    if ([labels[@"openGui"] isKindOfClass:[NSString class]]) self.openGuiItem.title = labels[@"openGui"];
    if ([labels[@"openWebUi"] isKindOfClass:[NSString class]]) self.openWebUiItem.title = labels[@"openWebUi"];
    if ([labels[@"voiceWake"] isKindOfClass:[NSString class]]) self.voiceWakeItem.title = labels[@"voiceWake"];
    if ([labels[@"resetCss"] isKindOfClass:[NSString class]]) self.resetCssItem.title = labels[@"resetCss"];
    if ([labels[@"quit"] isKindOfClass:[NSString class]]) self.quitItem.title = labels[@"quit"];
  }
}

- (void)onOpenGui:(id)sender { (void)sender; emitJSON(@{ @"event": @"action", @"id": @"open-gui" }); }
- (void)onOpenWebUi:(id)sender { (void)sender; emitJSON(@{ @"event": @"action", @"id": @"open-webui" }); }
- (void)onToggleVoice:(id)sender { (void)sender; emitJSON(@{ @"event": @"action", @"id": @"toggle-voice-wake" }); }
- (void)onResetCss:(id)sender { (void)sender; emitJSON(@{ @"event": @"action", @"id": @"reset-css" }); }
- (void)onQuit:(id)sender { (void)sender; emitJSON(@{ @"event": @"action", @"id": @"quit" }); }

@end

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    NSString *iconPath = nil;
    for (int i = 1; i + 1 < argc; i++) {
      if (strcmp(argv[i], "--icon") == 0) {
        iconPath = [NSString stringWithUTF8String:argv[i + 1]];
        break;
      }
    }
    NSApplication *app = [NSApplication sharedApplication];
    CibypTrayDelegate *delegate = [[CibypTrayDelegate alloc] init];
    delegate.iconPath = iconPath;
    app.delegate = delegate;
    [app run];
  }
  return 0;
}
