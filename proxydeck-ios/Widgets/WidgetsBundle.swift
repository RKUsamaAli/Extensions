import SwiftUI
import WidgetKit

@main
struct ProxyDeckWidgets: WidgetBundle {
    var body: some Widget {
        ProxyWidget()
        ConnectControl()
        ProxyLiveActivity()
    }
}
