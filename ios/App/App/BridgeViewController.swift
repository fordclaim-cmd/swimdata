import UIKit
import Capacitor

/// WKWebView keeps a back-forward list for pushState entries, so enabling
/// its edge-swipe gesture gives the React Router history a native swipe-back
/// for free. Nothing else about the bridge is changed.
class BridgeViewController: CAPBridgeViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        webView?.allowsBackForwardNavigationGestures = true
    }
}
