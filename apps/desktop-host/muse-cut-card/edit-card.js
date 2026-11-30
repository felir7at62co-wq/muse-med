"use strict";
var EditCard = (() => {
  var __create = Object.create;
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __getProtoOf = Object.getPrototypeOf;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __esm = (fn, res, err) => function __init() {
    if (err) throw err[0];
    try {
      return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
    } catch (e) {
      throw err = [e], e;
    }
  };
  var __commonJS = (cb, mod) => function __require() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
    // If the importer is in node compatibility mode or this is not an ESM
    // file that has been converted to a CommonJS file using a Babel-
    // compatible transform (i.e. "__esModule" has not been set), then set
    // "default" to the CommonJS "module.exports" for node compatibility.
    isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
    mod
  ));
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // <define:import.meta.env>
  var init_define_import_meta_env = __esm({
    "<define:import.meta.env>"() {
    }
  });

  // node_modules/.pnpm/react@18.3.1/node_modules/react/cjs/react.production.min.js
  var require_react_production_min = __commonJS({
    "node_modules/.pnpm/react@18.3.1/node_modules/react/cjs/react.production.min.js"(exports) {
      "use strict";
      init_define_import_meta_env();
      var l = /* @__PURE__ */ Symbol.for("react.element");
      var n = /* @__PURE__ */ Symbol.for("react.portal");
      var p = /* @__PURE__ */ Symbol.for("react.fragment");
      var q = /* @__PURE__ */ Symbol.for("react.strict_mode");
      var r = /* @__PURE__ */ Symbol.for("react.profiler");
      var t = /* @__PURE__ */ Symbol.for("react.provider");
      var u = /* @__PURE__ */ Symbol.for("react.context");
      var v = /* @__PURE__ */ Symbol.for("react.forward_ref");
      var w = /* @__PURE__ */ Symbol.for("react.suspense");
      var x = /* @__PURE__ */ Symbol.for("react.memo");
      var y = /* @__PURE__ */ Symbol.for("react.lazy");
      var z = Symbol.iterator;
      function A(a) {
        if (null === a || "object" !== typeof a) return null;
        a = z && a[z] || a["@@iterator"];
        return "function" === typeof a ? a : null;
      }
      var B = { isMounted: function() {
        return false;
      }, enqueueForceUpdate: function() {
      }, enqueueReplaceState: function() {
      }, enqueueSetState: function() {
      } };
      var C = Object.assign;
      var D = {};
      function E(a, b, e) {
        this.props = a;
        this.context = b;
        this.refs = D;
        this.updater = e || B;
      }
      E.prototype.isReactComponent = {};
      E.prototype.setState = function(a, b) {
        if ("object" !== typeof a && "function" !== typeof a && null != a) throw Error("setState(...): takes an object of state variables to update or a function which returns an object of state variables.");
        this.updater.enqueueSetState(this, a, b, "setState");
      };
      E.prototype.forceUpdate = function(a) {
        this.updater.enqueueForceUpdate(this, a, "forceUpdate");
      };
      function F() {
      }
      F.prototype = E.prototype;
      function G(a, b, e) {
        this.props = a;
        this.context = b;
        this.refs = D;
        this.updater = e || B;
      }
      var H = G.prototype = new F();
      H.constructor = G;
      C(H, E.prototype);
      H.isPureReactComponent = true;
      var I = Array.isArray;
      var J = Object.prototype.hasOwnProperty;
      var K = { current: null };
      var L = { key: true, ref: true, __self: true, __source: true };
      function M(a, b, e) {
        var d, c = {}, k = null, h = null;
        if (null != b) for (d in void 0 !== b.ref && (h = b.ref), void 0 !== b.key && (k = "" + b.key), b) J.call(b, d) && !L.hasOwnProperty(d) && (c[d] = b[d]);
        var g = arguments.length - 2;
        if (1 === g) c.children = e;
        else if (1 < g) {
          for (var f = Array(g), m = 0; m < g; m++) f[m] = arguments[m + 2];
          c.children = f;
        }
        if (a && a.defaultProps) for (d in g = a.defaultProps, g) void 0 === c[d] && (c[d] = g[d]);
        return { $$typeof: l, type: a, key: k, ref: h, props: c, _owner: K.current };
      }
      function N(a, b) {
        return { $$typeof: l, type: a.type, key: b, ref: a.ref, props: a.props, _owner: a._owner };
      }
      function O(a) {
        return "object" === typeof a && null !== a && a.$$typeof === l;
      }
      function escape(a) {
        var b = { "=": "=0", ":": "=2" };
        return "$" + a.replace(/[=:]/g, function(a2) {
          return b[a2];
        });
      }
      var P = /\/+/g;
      function Q(a, b) {
        return "object" === typeof a && null !== a && null != a.key ? escape("" + a.key) : b.toString(36);
      }
      function R(a, b, e, d, c) {
        var k = typeof a;
        if ("undefined" === k || "boolean" === k) a = null;
        var h = false;
        if (null === a) h = true;
        else switch (k) {
          case "string":
          case "number":
            h = true;
            break;
          case "object":
            switch (a.$$typeof) {
              case l:
              case n:
                h = true;
            }
        }
        if (h) return h = a, c = c(h), a = "" === d ? "." + Q(h, 0) : d, I(c) ? (e = "", null != a && (e = a.replace(P, "$&/") + "/"), R(c, b, e, "", function(a2) {
          return a2;
        })) : null != c && (O(c) && (c = N(c, e + (!c.key || h && h.key === c.key ? "" : ("" + c.key).replace(P, "$&/") + "/") + a)), b.push(c)), 1;
        h = 0;
        d = "" === d ? "." : d + ":";
        if (I(a)) for (var g = 0; g < a.length; g++) {
          k = a[g];
          var f = d + Q(k, g);
          h += R(k, b, e, f, c);
        }
        else if (f = A(a), "function" === typeof f) for (a = f.call(a), g = 0; !(k = a.next()).done; ) k = k.value, f = d + Q(k, g++), h += R(k, b, e, f, c);
        else if ("object" === k) throw b = String(a), Error("Objects are not valid as a React child (found: " + ("[object Object]" === b ? "object with keys {" + Object.keys(a).join(", ") + "}" : b) + "). If you meant to render a collection of children, use an array instead.");
        return h;
      }
      function S(a, b, e) {
        if (null == a) return a;
        var d = [], c = 0;
        R(a, d, "", "", function(a2) {
          return b.call(e, a2, c++);
        });
        return d;
      }
      function T(a) {
        if (-1 === a._status) {
          var b = a._result;
          b = b();
          b.then(function(b2) {
            if (0 === a._status || -1 === a._status) a._status = 1, a._result = b2;
          }, function(b2) {
            if (0 === a._status || -1 === a._status) a._status = 2, a._result = b2;
          });
          -1 === a._status && (a._status = 0, a._result = b);
        }
        if (1 === a._status) return a._result.default;
        throw a._result;
      }
      var U = { current: null };
      var V = { transition: null };
      var W = { ReactCurrentDispatcher: U, ReactCurrentBatchConfig: V, ReactCurrentOwner: K };
      function X() {
        throw Error("act(...) is not supported in production builds of React.");
      }
      exports.Children = { map: S, forEach: function(a, b, e) {
        S(a, function() {
          b.apply(this, arguments);
        }, e);
      }, count: function(a) {
        var b = 0;
        S(a, function() {
          b++;
        });
        return b;
      }, toArray: function(a) {
        return S(a, function(a2) {
          return a2;
        }) || [];
      }, only: function(a) {
        if (!O(a)) throw Error("React.Children.only expected to receive a single React element child.");
        return a;
      } };
      exports.Component = E;
      exports.Fragment = p;
      exports.Profiler = r;
      exports.PureComponent = G;
      exports.StrictMode = q;
      exports.Suspense = w;
      exports.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED = W;
      exports.act = X;
      exports.cloneElement = function(a, b, e) {
        if (null === a || void 0 === a) throw Error("React.cloneElement(...): The argument must be a React element, but you passed " + a + ".");
        var d = C({}, a.props), c = a.key, k = a.ref, h = a._owner;
        if (null != b) {
          void 0 !== b.ref && (k = b.ref, h = K.current);
          void 0 !== b.key && (c = "" + b.key);
          if (a.type && a.type.defaultProps) var g = a.type.defaultProps;
          for (f in b) J.call(b, f) && !L.hasOwnProperty(f) && (d[f] = void 0 === b[f] && void 0 !== g ? g[f] : b[f]);
        }
        var f = arguments.length - 2;
        if (1 === f) d.children = e;
        else if (1 < f) {
          g = Array(f);
          for (var m = 0; m < f; m++) g[m] = arguments[m + 2];
          d.children = g;
        }
        return { $$typeof: l, type: a.type, key: c, ref: k, props: d, _owner: h };
      };
      exports.createContext = function(a) {
        a = { $$typeof: u, _currentValue: a, _currentValue2: a, _threadCount: 0, Provider: null, Consumer: null, _defaultValue: null, _globalName: null };
        a.Provider = { $$typeof: t, _context: a };
        return a.Consumer = a;
      };
      exports.createElement = M;
      exports.createFactory = function(a) {
        var b = M.bind(null, a);
        b.type = a;
        return b;
      };
      exports.createRef = function() {
        return { current: null };
      };
      exports.forwardRef = function(a) {
        return { $$typeof: v, render: a };
      };
      exports.isValidElement = O;
      exports.lazy = function(a) {
        return { $$typeof: y, _payload: { _status: -1, _result: a }, _init: T };
      };
      exports.memo = function(a, b) {
        return { $$typeof: x, type: a, compare: void 0 === b ? null : b };
      };
      exports.startTransition = function(a) {
        var b = V.transition;
        V.transition = {};
        try {
          a();
        } finally {
          V.transition = b;
        }
      };
      exports.unstable_act = X;
      exports.useCallback = function(a, b) {
        return U.current.useCallback(a, b);
      };
      exports.useContext = function(a) {
        return U.current.useContext(a);
      };
      exports.useDebugValue = function() {
      };
      exports.useDeferredValue = function(a) {
        return U.current.useDeferredValue(a);
      };
      exports.useEffect = function(a, b) {
        return U.current.useEffect(a, b);
      };
      exports.useId = function() {
        return U.current.useId();
      };
      exports.useImperativeHandle = function(a, b, e) {
        return U.current.useImperativeHandle(a, b, e);
      };
      exports.useInsertionEffect = function(a, b) {
        return U.current.useInsertionEffect(a, b);
      };
      exports.useLayoutEffect = function(a, b) {
        return U.current.useLayoutEffect(a, b);
      };
      exports.useMemo = function(a, b) {
        return U.current.useMemo(a, b);
      };
      exports.useReducer = function(a, b, e) {
        return U.current.useReducer(a, b, e);
      };
      exports.useRef = function(a) {
        return U.current.useRef(a);
      };
      exports.useState = function(a) {
        return U.current.useState(a);
      };
      exports.useSyncExternalStore = function(a, b, e) {
        return U.current.useSyncExternalStore(a, b, e);
      };
      exports.useTransition = function() {
        return U.current.useTransition();
      };
      exports.version = "18.3.1";
    }
  });

  // node_modules/.pnpm/react@18.3.1/node_modules/react/index.js
  var require_react = __commonJS({
    "node_modules/.pnpm/react@18.3.1/node_modules/react/index.js"(exports, module) {
      "use strict";
      init_define_import_meta_env();
      if (true) {
        module.exports = require_react_production_min();
      } else {
        module.exports = null;
      }
    }
  });

  // node_modules/.pnpm/scheduler@0.23.2/node_modules/scheduler/cjs/scheduler.production.min.js
  var require_scheduler_production_min = __commonJS({
    "node_modules/.pnpm/scheduler@0.23.2/node_modules/scheduler/cjs/scheduler.production.min.js"(exports) {
      "use strict";
      init_define_import_meta_env();
      function f(a, b) {
        var c = a.length;
        a.push(b);
        a: for (; 0 < c; ) {
          var d = c - 1 >>> 1, e = a[d];
          if (0 < g(e, b)) a[d] = b, a[c] = e, c = d;
          else break a;
        }
      }
      function h(a) {
        return 0 === a.length ? null : a[0];
      }
      function k(a) {
        if (0 === a.length) return null;
        var b = a[0], c = a.pop();
        if (c !== b) {
          a[0] = c;
          a: for (var d = 0, e = a.length, w = e >>> 1; d < w; ) {
            var m = 2 * (d + 1) - 1, C = a[m], n = m + 1, x = a[n];
            if (0 > g(C, c)) n < e && 0 > g(x, C) ? (a[d] = x, a[n] = c, d = n) : (a[d] = C, a[m] = c, d = m);
            else if (n < e && 0 > g(x, c)) a[d] = x, a[n] = c, d = n;
            else break a;
          }
        }
        return b;
      }
      function g(a, b) {
        var c = a.sortIndex - b.sortIndex;
        return 0 !== c ? c : a.id - b.id;
      }
      if ("object" === typeof performance && "function" === typeof performance.now) {
        l = performance;
        exports.unstable_now = function() {
          return l.now();
        };
      } else {
        p = Date, q = p.now();
        exports.unstable_now = function() {
          return p.now() - q;
        };
      }
      var l;
      var p;
      var q;
      var r = [];
      var t = [];
      var u = 1;
      var v = null;
      var y = 3;
      var z = false;
      var A = false;
      var B = false;
      var D = "function" === typeof setTimeout ? setTimeout : null;
      var E = "function" === typeof clearTimeout ? clearTimeout : null;
      var F = "undefined" !== typeof setImmediate ? setImmediate : null;
      "undefined" !== typeof navigator && void 0 !== navigator.scheduling && void 0 !== navigator.scheduling.isInputPending && navigator.scheduling.isInputPending.bind(navigator.scheduling);
      function G(a) {
        for (var b = h(t); null !== b; ) {
          if (null === b.callback) k(t);
          else if (b.startTime <= a) k(t), b.sortIndex = b.expirationTime, f(r, b);
          else break;
          b = h(t);
        }
      }
      function H(a) {
        B = false;
        G(a);
        if (!A) if (null !== h(r)) A = true, I(J);
        else {
          var b = h(t);
          null !== b && K(H, b.startTime - a);
        }
      }
      function J(a, b) {
        A = false;
        B && (B = false, E(L), L = -1);
        z = true;
        var c = y;
        try {
          G(b);
          for (v = h(r); null !== v && (!(v.expirationTime > b) || a && !M()); ) {
            var d = v.callback;
            if ("function" === typeof d) {
              v.callback = null;
              y = v.priorityLevel;
              var e = d(v.expirationTime <= b);
              b = exports.unstable_now();
              "function" === typeof e ? v.callback = e : v === h(r) && k(r);
              G(b);
            } else k(r);
            v = h(r);
          }
          if (null !== v) var w = true;
          else {
            var m = h(t);
            null !== m && K(H, m.startTime - b);
            w = false;
          }
          return w;
        } finally {
          v = null, y = c, z = false;
        }
      }
      var N = false;
      var O = null;
      var L = -1;
      var P = 5;
      var Q = -1;
      function M() {
        return exports.unstable_now() - Q < P ? false : true;
      }
      function R() {
        if (null !== O) {
          var a = exports.unstable_now();
          Q = a;
          var b = true;
          try {
            b = O(true, a);
          } finally {
            b ? S() : (N = false, O = null);
          }
        } else N = false;
      }
      var S;
      if ("function" === typeof F) S = function() {
        F(R);
      };
      else if ("undefined" !== typeof MessageChannel) {
        T = new MessageChannel(), U = T.port2;
        T.port1.onmessage = R;
        S = function() {
          U.postMessage(null);
        };
      } else S = function() {
        D(R, 0);
      };
      var T;
      var U;
      function I(a) {
        O = a;
        N || (N = true, S());
      }
      function K(a, b) {
        L = D(function() {
          a(exports.unstable_now());
        }, b);
      }
      exports.unstable_IdlePriority = 5;
      exports.unstable_ImmediatePriority = 1;
      exports.unstable_LowPriority = 4;
      exports.unstable_NormalPriority = 3;
      exports.unstable_Profiling = null;
      exports.unstable_UserBlockingPriority = 2;
      exports.unstable_cancelCallback = function(a) {
        a.callback = null;
      };
      exports.unstable_continueExecution = function() {
        A || z || (A = true, I(J));
      };
      exports.unstable_forceFrameRate = function(a) {
        0 > a || 125 < a ? console.error("forceFrameRate takes a positive int between 0 and 125, forcing frame rates higher than 125 fps is not supported") : P = 0 < a ? Math.floor(1e3 / a) : 5;
      };
      exports.unstable_getCurrentPriorityLevel = function() {
        return y;
      };
      exports.unstable_getFirstCallbackNode = function() {
        return h(r);
      };
      exports.unstable_next = function(a) {
        switch (y) {
          case 1:
          case 2:
          case 3:
            var b = 3;
            break;
          default:
            b = y;
        }
        var c = y;
        y = b;
        try {
          return a();
        } finally {
          y = c;
        }
      };
      exports.unstable_pauseExecution = function() {
      };
      exports.unstable_requestPaint = function() {
      };
      exports.unstable_runWithPriority = function(a, b) {
        switch (a) {
          case 1:
          case 2:
          case 3:
          case 4:
          case 5:
            break;
          default:
            a = 3;
        }
        var c = y;
        y = a;
        try {
          return b();
        } finally {
          y = c;
        }
      };
      exports.unstable_scheduleCallback = function(a, b, c) {
        var d = exports.unstable_now();
        "object" === typeof c && null !== c ? (c = c.delay, c = "number" === typeof c && 0 < c ? d + c : d) : c = d;
        switch (a) {
          case 1:
            var e = -1;
            break;
          case 2:
            e = 250;
            break;
          case 5:
            e = 1073741823;
            break;
          case 4:
            e = 1e4;
            break;
          default:
            e = 5e3;
        }
        e = c + e;
        a = { id: u++, callback: b, priorityLevel: a, startTime: c, expirationTime: e, sortIndex: -1 };
        c > d ? (a.sortIndex = c, f(t, a), null === h(r) && a === h(t) && (B ? (E(L), L = -1) : B = true, K(H, c - d))) : (a.sortIndex = e, f(r, a), A || z || (A = true, I(J)));
        return a;
      };
      exports.unstable_shouldYield = M;
      exports.unstable_wrapCallback = function(a) {
        var b = y;
        return function() {
          var c = y;
          y = b;
          try {
            return a.apply(this, arguments);
          } finally {
            y = c;
          }
        };
      };
    }
  });

  // node_modules/.pnpm/scheduler@0.23.2/node_modules/scheduler/index.js
  var require_scheduler = __commonJS({
    "node_modules/.pnpm/scheduler@0.23.2/node_modules/scheduler/index.js"(exports, module) {
      "use strict";
      init_define_import_meta_env();
      if (true) {
        module.exports = require_scheduler_production_min();
      } else {
        module.exports = null;
      }
    }
  });

  // node_modules/.pnpm/react-dom@18.3.1_react@18.3.1/node_modules/react-dom/cjs/react-dom.production.min.js
  var require_react_dom_production_min = __commonJS({
    "node_modules/.pnpm/react-dom@18.3.1_react@18.3.1/node_modules/react-dom/cjs/react-dom.production.min.js"(exports) {
      "use strict";
      init_define_import_meta_env();
      var aa = require_react();
      var ca = require_scheduler();
      function p(a) {
        for (var b = "https://reactjs.org/docs/error-decoder.html?invariant=" + a, c = 1; c < arguments.length; c++) b += "&args[]=" + encodeURIComponent(arguments[c]);
        return "Minified React error #" + a + "; visit " + b + " for the full message or use the non-minified dev environment for full errors and additional helpful warnings.";
      }
      var da = /* @__PURE__ */ new Set();
      var ea = {};
      function fa(a, b) {
        ha(a, b);
        ha(a + "Capture", b);
      }
      function ha(a, b) {
        ea[a] = b;
        for (a = 0; a < b.length; a++) da.add(b[a]);
      }
      var ia = !("undefined" === typeof window || "undefined" === typeof window.document || "undefined" === typeof window.document.createElement);
      var ja = Object.prototype.hasOwnProperty;
      var ka = /^[:A-Z_a-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD][:A-Z_a-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\-.0-9\u00B7\u0300-\u036F\u203F-\u2040]*$/;
      var la = {};
      var ma = {};
      function oa(a) {
        if (ja.call(ma, a)) return true;
        if (ja.call(la, a)) return false;
        if (ka.test(a)) return ma[a] = true;
        la[a] = true;
        return false;
      }
      function pa(a, b, c, d) {
        if (null !== c && 0 === c.type) return false;
        switch (typeof b) {
          case "function":
          case "symbol":
            return true;
          case "boolean":
            if (d) return false;
            if (null !== c) return !c.acceptsBooleans;
            a = a.toLowerCase().slice(0, 5);
            return "data-" !== a && "aria-" !== a;
          default:
            return false;
        }
      }
      function qa(a, b, c, d) {
        if (null === b || "undefined" === typeof b || pa(a, b, c, d)) return true;
        if (d) return false;
        if (null !== c) switch (c.type) {
          case 3:
            return !b;
          case 4:
            return false === b;
          case 5:
            return isNaN(b);
          case 6:
            return isNaN(b) || 1 > b;
        }
        return false;
      }
      function v(a, b, c, d, e, f, g) {
        this.acceptsBooleans = 2 === b || 3 === b || 4 === b;
        this.attributeName = d;
        this.attributeNamespace = e;
        this.mustUseProperty = c;
        this.propertyName = a;
        this.type = b;
        this.sanitizeURL = f;
        this.removeEmptyString = g;
      }
      var z = {};
      "children dangerouslySetInnerHTML defaultValue defaultChecked innerHTML suppressContentEditableWarning suppressHydrationWarning style".split(" ").forEach(function(a) {
        z[a] = new v(a, 0, false, a, null, false, false);
      });
      [["acceptCharset", "accept-charset"], ["className", "class"], ["htmlFor", "for"], ["httpEquiv", "http-equiv"]].forEach(function(a) {
        var b = a[0];
        z[b] = new v(b, 1, false, a[1], null, false, false);
      });
      ["contentEditable", "draggable", "spellCheck", "value"].forEach(function(a) {
        z[a] = new v(a, 2, false, a.toLowerCase(), null, false, false);
      });
      ["autoReverse", "externalResourcesRequired", "focusable", "preserveAlpha"].forEach(function(a) {
        z[a] = new v(a, 2, false, a, null, false, false);
      });
      "allowFullScreen async autoFocus autoPlay controls default defer disabled disablePictureInPicture disableRemotePlayback formNoValidate hidden loop noModule noValidate open playsInline readOnly required reversed scoped seamless itemScope".split(" ").forEach(function(a) {
        z[a] = new v(a, 3, false, a.toLowerCase(), null, false, false);
      });
      ["checked", "multiple", "muted", "selected"].forEach(function(a) {
        z[a] = new v(a, 3, true, a, null, false, false);
      });
      ["capture", "download"].forEach(function(a) {
        z[a] = new v(a, 4, false, a, null, false, false);
      });
      ["cols", "rows", "size", "span"].forEach(function(a) {
        z[a] = new v(a, 6, false, a, null, false, false);
      });
      ["rowSpan", "start"].forEach(function(a) {
        z[a] = new v(a, 5, false, a.toLowerCase(), null, false, false);
      });
      var ra = /[\-:]([a-z])/g;
      function sa(a) {
        return a[1].toUpperCase();
      }
      "accent-height alignment-baseline arabic-form baseline-shift cap-height clip-path clip-rule color-interpolation color-interpolation-filters color-profile color-rendering dominant-baseline enable-background fill-opacity fill-rule flood-color flood-opacity font-family font-size font-size-adjust font-stretch font-style font-variant font-weight glyph-name glyph-orientation-horizontal glyph-orientation-vertical horiz-adv-x horiz-origin-x image-rendering letter-spacing lighting-color marker-end marker-mid marker-start overline-position overline-thickness paint-order panose-1 pointer-events rendering-intent shape-rendering stop-color stop-opacity strikethrough-position strikethrough-thickness stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity stroke-width text-anchor text-decoration text-rendering underline-position underline-thickness unicode-bidi unicode-range units-per-em v-alphabetic v-hanging v-ideographic v-mathematical vector-effect vert-adv-y vert-origin-x vert-origin-y word-spacing writing-mode xmlns:xlink x-height".split(" ").forEach(function(a) {
        var b = a.replace(
          ra,
          sa
        );
        z[b] = new v(b, 1, false, a, null, false, false);
      });
      "xlink:actuate xlink:arcrole xlink:role xlink:show xlink:title xlink:type".split(" ").forEach(function(a) {
        var b = a.replace(ra, sa);
        z[b] = new v(b, 1, false, a, "http://www.w3.org/1999/xlink", false, false);
      });
      ["xml:base", "xml:lang", "xml:space"].forEach(function(a) {
        var b = a.replace(ra, sa);
        z[b] = new v(b, 1, false, a, "http://www.w3.org/XML/1998/namespace", false, false);
      });
      ["tabIndex", "crossOrigin"].forEach(function(a) {
        z[a] = new v(a, 1, false, a.toLowerCase(), null, false, false);
      });
      z.xlinkHref = new v("xlinkHref", 1, false, "xlink:href", "http://www.w3.org/1999/xlink", true, false);
      ["src", "href", "action", "formAction"].forEach(function(a) {
        z[a] = new v(a, 1, false, a.toLowerCase(), null, true, true);
      });
      function ta(a, b, c, d) {
        var e = z.hasOwnProperty(b) ? z[b] : null;
        if (null !== e ? 0 !== e.type : d || !(2 < b.length) || "o" !== b[0] && "O" !== b[0] || "n" !== b[1] && "N" !== b[1]) qa(b, c, e, d) && (c = null), d || null === e ? oa(b) && (null === c ? a.removeAttribute(b) : a.setAttribute(b, "" + c)) : e.mustUseProperty ? a[e.propertyName] = null === c ? 3 === e.type ? false : "" : c : (b = e.attributeName, d = e.attributeNamespace, null === c ? a.removeAttribute(b) : (e = e.type, c = 3 === e || 4 === e && true === c ? "" : "" + c, d ? a.setAttributeNS(d, b, c) : a.setAttribute(b, c)));
      }
      var ua = aa.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
      var va = /* @__PURE__ */ Symbol.for("react.element");
      var wa = /* @__PURE__ */ Symbol.for("react.portal");
      var ya = /* @__PURE__ */ Symbol.for("react.fragment");
      var za = /* @__PURE__ */ Symbol.for("react.strict_mode");
      var Aa = /* @__PURE__ */ Symbol.for("react.profiler");
      var Ba = /* @__PURE__ */ Symbol.for("react.provider");
      var Ca = /* @__PURE__ */ Symbol.for("react.context");
      var Da = /* @__PURE__ */ Symbol.for("react.forward_ref");
      var Ea = /* @__PURE__ */ Symbol.for("react.suspense");
      var Fa = /* @__PURE__ */ Symbol.for("react.suspense_list");
      var Ga = /* @__PURE__ */ Symbol.for("react.memo");
      var Ha = /* @__PURE__ */ Symbol.for("react.lazy");
      var Ia = /* @__PURE__ */ Symbol.for("react.offscreen");
      var Ja = Symbol.iterator;
      function Ka(a) {
        if (null === a || "object" !== typeof a) return null;
        a = Ja && a[Ja] || a["@@iterator"];
        return "function" === typeof a ? a : null;
      }
      var A = Object.assign;
      var La;
      function Ma(a) {
        if (void 0 === La) try {
          throw Error();
        } catch (c) {
          var b = c.stack.trim().match(/\n( *(at )?)/);
          La = b && b[1] || "";
        }
        return "\n" + La + a;
      }
      var Na = false;
      function Oa(a, b) {
        if (!a || Na) return "";
        Na = true;
        var c = Error.prepareStackTrace;
        Error.prepareStackTrace = void 0;
        try {
          if (b) if (b = function() {
            throw Error();
          }, Object.defineProperty(b.prototype, "props", { set: function() {
            throw Error();
          } }), "object" === typeof Reflect && Reflect.construct) {
            try {
              Reflect.construct(b, []);
            } catch (l) {
              var d = l;
            }
            Reflect.construct(a, [], b);
          } else {
            try {
              b.call();
            } catch (l) {
              d = l;
            }
            a.call(b.prototype);
          }
          else {
            try {
              throw Error();
            } catch (l) {
              d = l;
            }
            a();
          }
        } catch (l) {
          if (l && d && "string" === typeof l.stack) {
            for (var e = l.stack.split("\n"), f = d.stack.split("\n"), g = e.length - 1, h = f.length - 1; 1 <= g && 0 <= h && e[g] !== f[h]; ) h--;
            for (; 1 <= g && 0 <= h; g--, h--) if (e[g] !== f[h]) {
              if (1 !== g || 1 !== h) {
                do
                  if (g--, h--, 0 > h || e[g] !== f[h]) {
                    var k = "\n" + e[g].replace(" at new ", " at ");
                    a.displayName && k.includes("<anonymous>") && (k = k.replace("<anonymous>", a.displayName));
                    return k;
                  }
                while (1 <= g && 0 <= h);
              }
              break;
            }
          }
        } finally {
          Na = false, Error.prepareStackTrace = c;
        }
        return (a = a ? a.displayName || a.name : "") ? Ma(a) : "";
      }
      function Pa(a) {
        switch (a.tag) {
          case 5:
            return Ma(a.type);
          case 16:
            return Ma("Lazy");
          case 13:
            return Ma("Suspense");
          case 19:
            return Ma("SuspenseList");
          case 0:
          case 2:
          case 15:
            return a = Oa(a.type, false), a;
          case 11:
            return a = Oa(a.type.render, false), a;
          case 1:
            return a = Oa(a.type, true), a;
          default:
            return "";
        }
      }
      function Qa(a) {
        if (null == a) return null;
        if ("function" === typeof a) return a.displayName || a.name || null;
        if ("string" === typeof a) return a;
        switch (a) {
          case ya:
            return "Fragment";
          case wa:
            return "Portal";
          case Aa:
            return "Profiler";
          case za:
            return "StrictMode";
          case Ea:
            return "Suspense";
          case Fa:
            return "SuspenseList";
        }
        if ("object" === typeof a) switch (a.$$typeof) {
          case Ca:
            return (a.displayName || "Context") + ".Consumer";
          case Ba:
            return (a._context.displayName || "Context") + ".Provider";
          case Da:
            var b = a.render;
            a = a.displayName;
            a || (a = b.displayName || b.name || "", a = "" !== a ? "ForwardRef(" + a + ")" : "ForwardRef");
            return a;
          case Ga:
            return b = a.displayName || null, null !== b ? b : Qa(a.type) || "Memo";
          case Ha:
            b = a._payload;
            a = a._init;
            try {
              return Qa(a(b));
            } catch (c) {
            }
        }
        return null;
      }
      function Ra(a) {
        var b = a.type;
        switch (a.tag) {
          case 24:
            return "Cache";
          case 9:
            return (b.displayName || "Context") + ".Consumer";
          case 10:
            return (b._context.displayName || "Context") + ".Provider";
          case 18:
            return "DehydratedFragment";
          case 11:
            return a = b.render, a = a.displayName || a.name || "", b.displayName || ("" !== a ? "ForwardRef(" + a + ")" : "ForwardRef");
          case 7:
            return "Fragment";
          case 5:
            return b;
          case 4:
            return "Portal";
          case 3:
            return "Root";
          case 6:
            return "Text";
          case 16:
            return Qa(b);
          case 8:
            return b === za ? "StrictMode" : "Mode";
          case 22:
            return "Offscreen";
          case 12:
            return "Profiler";
          case 21:
            return "Scope";
          case 13:
            return "Suspense";
          case 19:
            return "SuspenseList";
          case 25:
            return "TracingMarker";
          case 1:
          case 0:
          case 17:
          case 2:
          case 14:
          case 15:
            if ("function" === typeof b) return b.displayName || b.name || null;
            if ("string" === typeof b) return b;
        }
        return null;
      }
      function Sa(a) {
        switch (typeof a) {
          case "boolean":
          case "number":
          case "string":
          case "undefined":
            return a;
          case "object":
            return a;
          default:
            return "";
        }
      }
      function Ta(a) {
        var b = a.type;
        return (a = a.nodeName) && "input" === a.toLowerCase() && ("checkbox" === b || "radio" === b);
      }
      function Ua(a) {
        var b = Ta(a) ? "checked" : "value", c = Object.getOwnPropertyDescriptor(a.constructor.prototype, b), d = "" + a[b];
        if (!a.hasOwnProperty(b) && "undefined" !== typeof c && "function" === typeof c.get && "function" === typeof c.set) {
          var e = c.get, f = c.set;
          Object.defineProperty(a, b, { configurable: true, get: function() {
            return e.call(this);
          }, set: function(a2) {
            d = "" + a2;
            f.call(this, a2);
          } });
          Object.defineProperty(a, b, { enumerable: c.enumerable });
          return { getValue: function() {
            return d;
          }, setValue: function(a2) {
            d = "" + a2;
          }, stopTracking: function() {
            a._valueTracker = null;
            delete a[b];
          } };
        }
      }
      function Va(a) {
        a._valueTracker || (a._valueTracker = Ua(a));
      }
      function Wa(a) {
        if (!a) return false;
        var b = a._valueTracker;
        if (!b) return true;
        var c = b.getValue();
        var d = "";
        a && (d = Ta(a) ? a.checked ? "true" : "false" : a.value);
        a = d;
        return a !== c ? (b.setValue(a), true) : false;
      }
      function Xa(a) {
        a = a || ("undefined" !== typeof document ? document : void 0);
        if ("undefined" === typeof a) return null;
        try {
          return a.activeElement || a.body;
        } catch (b) {
          return a.body;
        }
      }
      function Ya(a, b) {
        var c = b.checked;
        return A({}, b, { defaultChecked: void 0, defaultValue: void 0, value: void 0, checked: null != c ? c : a._wrapperState.initialChecked });
      }
      function Za(a, b) {
        var c = null == b.defaultValue ? "" : b.defaultValue, d = null != b.checked ? b.checked : b.defaultChecked;
        c = Sa(null != b.value ? b.value : c);
        a._wrapperState = { initialChecked: d, initialValue: c, controlled: "checkbox" === b.type || "radio" === b.type ? null != b.checked : null != b.value };
      }
      function ab(a, b) {
        b = b.checked;
        null != b && ta(a, "checked", b, false);
      }
      function bb(a, b) {
        ab(a, b);
        var c = Sa(b.value), d = b.type;
        if (null != c) if ("number" === d) {
          if (0 === c && "" === a.value || a.value != c) a.value = "" + c;
        } else a.value !== "" + c && (a.value = "" + c);
        else if ("submit" === d || "reset" === d) {
          a.removeAttribute("value");
          return;
        }
        b.hasOwnProperty("value") ? cb(a, b.type, c) : b.hasOwnProperty("defaultValue") && cb(a, b.type, Sa(b.defaultValue));
        null == b.checked && null != b.defaultChecked && (a.defaultChecked = !!b.defaultChecked);
      }
      function db(a, b, c) {
        if (b.hasOwnProperty("value") || b.hasOwnProperty("defaultValue")) {
          var d = b.type;
          if (!("submit" !== d && "reset" !== d || void 0 !== b.value && null !== b.value)) return;
          b = "" + a._wrapperState.initialValue;
          c || b === a.value || (a.value = b);
          a.defaultValue = b;
        }
        c = a.name;
        "" !== c && (a.name = "");
        a.defaultChecked = !!a._wrapperState.initialChecked;
        "" !== c && (a.name = c);
      }
      function cb(a, b, c) {
        if ("number" !== b || Xa(a.ownerDocument) !== a) null == c ? a.defaultValue = "" + a._wrapperState.initialValue : a.defaultValue !== "" + c && (a.defaultValue = "" + c);
      }
      var eb = Array.isArray;
      function fb(a, b, c, d) {
        a = a.options;
        if (b) {
          b = {};
          for (var e = 0; e < c.length; e++) b["$" + c[e]] = true;
          for (c = 0; c < a.length; c++) e = b.hasOwnProperty("$" + a[c].value), a[c].selected !== e && (a[c].selected = e), e && d && (a[c].defaultSelected = true);
        } else {
          c = "" + Sa(c);
          b = null;
          for (e = 0; e < a.length; e++) {
            if (a[e].value === c) {
              a[e].selected = true;
              d && (a[e].defaultSelected = true);
              return;
            }
            null !== b || a[e].disabled || (b = a[e]);
          }
          null !== b && (b.selected = true);
        }
      }
      function gb(a, b) {
        if (null != b.dangerouslySetInnerHTML) throw Error(p(91));
        return A({}, b, { value: void 0, defaultValue: void 0, children: "" + a._wrapperState.initialValue });
      }
      function hb(a, b) {
        var c = b.value;
        if (null == c) {
          c = b.children;
          b = b.defaultValue;
          if (null != c) {
            if (null != b) throw Error(p(92));
            if (eb(c)) {
              if (1 < c.length) throw Error(p(93));
              c = c[0];
            }
            b = c;
          }
          null == b && (b = "");
          c = b;
        }
        a._wrapperState = { initialValue: Sa(c) };
      }
      function ib(a, b) {
        var c = Sa(b.value), d = Sa(b.defaultValue);
        null != c && (c = "" + c, c !== a.value && (a.value = c), null == b.defaultValue && a.defaultValue !== c && (a.defaultValue = c));
        null != d && (a.defaultValue = "" + d);
      }
      function jb(a) {
        var b = a.textContent;
        b === a._wrapperState.initialValue && "" !== b && null !== b && (a.value = b);
      }
      function kb(a) {
        switch (a) {
          case "svg":
            return "http://www.w3.org/2000/svg";
          case "math":
            return "http://www.w3.org/1998/Math/MathML";
          default:
            return "http://www.w3.org/1999/xhtml";
        }
      }
      function lb(a, b) {
        return null == a || "http://www.w3.org/1999/xhtml" === a ? kb(b) : "http://www.w3.org/2000/svg" === a && "foreignObject" === b ? "http://www.w3.org/1999/xhtml" : a;
      }
      var mb;
      var nb = (function(a) {
        return "undefined" !== typeof MSApp && MSApp.execUnsafeLocalFunction ? function(b, c, d, e) {
          MSApp.execUnsafeLocalFunction(function() {
            return a(b, c, d, e);
          });
        } : a;
      })(function(a, b) {
        if ("http://www.w3.org/2000/svg" !== a.namespaceURI || "innerHTML" in a) a.innerHTML = b;
        else {
          mb = mb || document.createElement("div");
          mb.innerHTML = "<svg>" + b.valueOf().toString() + "</svg>";
          for (b = mb.firstChild; a.firstChild; ) a.removeChild(a.firstChild);
          for (; b.firstChild; ) a.appendChild(b.firstChild);
        }
      });
      function ob(a, b) {
        if (b) {
          var c = a.firstChild;
          if (c && c === a.lastChild && 3 === c.nodeType) {
            c.nodeValue = b;
            return;
          }
        }
        a.textContent = b;
      }
      var pb = {
        animationIterationCount: true,
        aspectRatio: true,
        borderImageOutset: true,
        borderImageSlice: true,
        borderImageWidth: true,
        boxFlex: true,
        boxFlexGroup: true,
        boxOrdinalGroup: true,
        columnCount: true,
        columns: true,
        flex: true,
        flexGrow: true,
        flexPositive: true,
        flexShrink: true,
        flexNegative: true,
        flexOrder: true,
        gridArea: true,
        gridRow: true,
        gridRowEnd: true,
        gridRowSpan: true,
        gridRowStart: true,
        gridColumn: true,
        gridColumnEnd: true,
        gridColumnSpan: true,
        gridColumnStart: true,
        fontWeight: true,
        lineClamp: true,
        lineHeight: true,
        opacity: true,
        order: true,
        orphans: true,
        tabSize: true,
        widows: true,
        zIndex: true,
        zoom: true,
        fillOpacity: true,
        floodOpacity: true,
        stopOpacity: true,
        strokeDasharray: true,
        strokeDashoffset: true,
        strokeMiterlimit: true,
        strokeOpacity: true,
        strokeWidth: true
      };
      var qb = ["Webkit", "ms", "Moz", "O"];
      Object.keys(pb).forEach(function(a) {
        qb.forEach(function(b) {
          b = b + a.charAt(0).toUpperCase() + a.substring(1);
          pb[b] = pb[a];
        });
      });
      function rb(a, b, c) {
        return null == b || "boolean" === typeof b || "" === b ? "" : c || "number" !== typeof b || 0 === b || pb.hasOwnProperty(a) && pb[a] ? ("" + b).trim() : b + "px";
      }
      function sb(a, b) {
        a = a.style;
        for (var c in b) if (b.hasOwnProperty(c)) {
          var d = 0 === c.indexOf("--"), e = rb(c, b[c], d);
          "float" === c && (c = "cssFloat");
          d ? a.setProperty(c, e) : a[c] = e;
        }
      }
      var tb = A({ menuitem: true }, { area: true, base: true, br: true, col: true, embed: true, hr: true, img: true, input: true, keygen: true, link: true, meta: true, param: true, source: true, track: true, wbr: true });
      function ub(a, b) {
        if (b) {
          if (tb[a] && (null != b.children || null != b.dangerouslySetInnerHTML)) throw Error(p(137, a));
          if (null != b.dangerouslySetInnerHTML) {
            if (null != b.children) throw Error(p(60));
            if ("object" !== typeof b.dangerouslySetInnerHTML || !("__html" in b.dangerouslySetInnerHTML)) throw Error(p(61));
          }
          if (null != b.style && "object" !== typeof b.style) throw Error(p(62));
        }
      }
      function vb(a, b) {
        if (-1 === a.indexOf("-")) return "string" === typeof b.is;
        switch (a) {
          case "annotation-xml":
          case "color-profile":
          case "font-face":
          case "font-face-src":
          case "font-face-uri":
          case "font-face-format":
          case "font-face-name":
          case "missing-glyph":
            return false;
          default:
            return true;
        }
      }
      var wb = null;
      function xb(a) {
        a = a.target || a.srcElement || window;
        a.correspondingUseElement && (a = a.correspondingUseElement);
        return 3 === a.nodeType ? a.parentNode : a;
      }
      var yb = null;
      var zb = null;
      var Ab = null;
      function Bb(a) {
        if (a = Cb(a)) {
          if ("function" !== typeof yb) throw Error(p(280));
          var b = a.stateNode;
          b && (b = Db(b), yb(a.stateNode, a.type, b));
        }
      }
      function Eb(a) {
        zb ? Ab ? Ab.push(a) : Ab = [a] : zb = a;
      }
      function Fb() {
        if (zb) {
          var a = zb, b = Ab;
          Ab = zb = null;
          Bb(a);
          if (b) for (a = 0; a < b.length; a++) Bb(b[a]);
        }
      }
      function Gb(a, b) {
        return a(b);
      }
      function Hb() {
      }
      var Ib = false;
      function Jb(a, b, c) {
        if (Ib) return a(b, c);
        Ib = true;
        try {
          return Gb(a, b, c);
        } finally {
          if (Ib = false, null !== zb || null !== Ab) Hb(), Fb();
        }
      }
      function Kb(a, b) {
        var c = a.stateNode;
        if (null === c) return null;
        var d = Db(c);
        if (null === d) return null;
        c = d[b];
        a: switch (b) {
          case "onClick":
          case "onClickCapture":
          case "onDoubleClick":
          case "onDoubleClickCapture":
          case "onMouseDown":
          case "onMouseDownCapture":
          case "onMouseMove":
          case "onMouseMoveCapture":
          case "onMouseUp":
          case "onMouseUpCapture":
          case "onMouseEnter":
            (d = !d.disabled) || (a = a.type, d = !("button" === a || "input" === a || "select" === a || "textarea" === a));
            a = !d;
            break a;
          default:
            a = false;
        }
        if (a) return null;
        if (c && "function" !== typeof c) throw Error(p(231, b, typeof c));
        return c;
      }
      var Lb = false;
      if (ia) try {
        Mb = {};
        Object.defineProperty(Mb, "passive", { get: function() {
          Lb = true;
        } });
        window.addEventListener("test", Mb, Mb);
        window.removeEventListener("test", Mb, Mb);
      } catch (a) {
        Lb = false;
      }
      var Mb;
      function Nb(a, b, c, d, e, f, g, h, k) {
        var l = Array.prototype.slice.call(arguments, 3);
        try {
          b.apply(c, l);
        } catch (m) {
          this.onError(m);
        }
      }
      var Ob = false;
      var Pb = null;
      var Qb = false;
      var Rb = null;
      var Sb = { onError: function(a) {
        Ob = true;
        Pb = a;
      } };
      function Tb(a, b, c, d, e, f, g, h, k) {
        Ob = false;
        Pb = null;
        Nb.apply(Sb, arguments);
      }
      function Ub(a, b, c, d, e, f, g, h, k) {
        Tb.apply(this, arguments);
        if (Ob) {
          if (Ob) {
            var l = Pb;
            Ob = false;
            Pb = null;
          } else throw Error(p(198));
          Qb || (Qb = true, Rb = l);
        }
      }
      function Vb(a) {
        var b = a, c = a;
        if (a.alternate) for (; b.return; ) b = b.return;
        else {
          a = b;
          do
            b = a, 0 !== (b.flags & 4098) && (c = b.return), a = b.return;
          while (a);
        }
        return 3 === b.tag ? c : null;
      }
      function Wb(a) {
        if (13 === a.tag) {
          var b = a.memoizedState;
          null === b && (a = a.alternate, null !== a && (b = a.memoizedState));
          if (null !== b) return b.dehydrated;
        }
        return null;
      }
      function Xb(a) {
        if (Vb(a) !== a) throw Error(p(188));
      }
      function Yb(a) {
        var b = a.alternate;
        if (!b) {
          b = Vb(a);
          if (null === b) throw Error(p(188));
          return b !== a ? null : a;
        }
        for (var c = a, d = b; ; ) {
          var e = c.return;
          if (null === e) break;
          var f = e.alternate;
          if (null === f) {
            d = e.return;
            if (null !== d) {
              c = d;
              continue;
            }
            break;
          }
          if (e.child === f.child) {
            for (f = e.child; f; ) {
              if (f === c) return Xb(e), a;
              if (f === d) return Xb(e), b;
              f = f.sibling;
            }
            throw Error(p(188));
          }
          if (c.return !== d.return) c = e, d = f;
          else {
            for (var g = false, h = e.child; h; ) {
              if (h === c) {
                g = true;
                c = e;
                d = f;
                break;
              }
              if (h === d) {
                g = true;
                d = e;
                c = f;
                break;
              }
              h = h.sibling;
            }
            if (!g) {
              for (h = f.child; h; ) {
                if (h === c) {
                  g = true;
                  c = f;
                  d = e;
                  break;
                }
                if (h === d) {
                  g = true;
                  d = f;
                  c = e;
                  break;
                }
                h = h.sibling;
              }
              if (!g) throw Error(p(189));
            }
          }
          if (c.alternate !== d) throw Error(p(190));
        }
        if (3 !== c.tag) throw Error(p(188));
        return c.stateNode.current === c ? a : b;
      }
      function Zb(a) {
        a = Yb(a);
        return null !== a ? $b(a) : null;
      }
      function $b(a) {
        if (5 === a.tag || 6 === a.tag) return a;
        for (a = a.child; null !== a; ) {
          var b = $b(a);
          if (null !== b) return b;
          a = a.sibling;
        }
        return null;
      }
      var ac = ca.unstable_scheduleCallback;
      var bc = ca.unstable_cancelCallback;
      var cc = ca.unstable_shouldYield;
      var dc = ca.unstable_requestPaint;
      var B = ca.unstable_now;
      var ec = ca.unstable_getCurrentPriorityLevel;
      var fc = ca.unstable_ImmediatePriority;
      var gc = ca.unstable_UserBlockingPriority;
      var hc = ca.unstable_NormalPriority;
      var ic = ca.unstable_LowPriority;
      var jc = ca.unstable_IdlePriority;
      var kc = null;
      var lc = null;
      function mc(a) {
        if (lc && "function" === typeof lc.onCommitFiberRoot) try {
          lc.onCommitFiberRoot(kc, a, void 0, 128 === (a.current.flags & 128));
        } catch (b) {
        }
      }
      var oc = Math.clz32 ? Math.clz32 : nc;
      var pc = Math.log;
      var qc = Math.LN2;
      function nc(a) {
        a >>>= 0;
        return 0 === a ? 32 : 31 - (pc(a) / qc | 0) | 0;
      }
      var rc = 64;
      var sc = 4194304;
      function tc(a) {
        switch (a & -a) {
          case 1:
            return 1;
          case 2:
            return 2;
          case 4:
            return 4;
          case 8:
            return 8;
          case 16:
            return 16;
          case 32:
            return 32;
          case 64:
          case 128:
          case 256:
          case 512:
          case 1024:
          case 2048:
          case 4096:
          case 8192:
          case 16384:
          case 32768:
          case 65536:
          case 131072:
          case 262144:
          case 524288:
          case 1048576:
          case 2097152:
            return a & 4194240;
          case 4194304:
          case 8388608:
          case 16777216:
          case 33554432:
          case 67108864:
            return a & 130023424;
          case 134217728:
            return 134217728;
          case 268435456:
            return 268435456;
          case 536870912:
            return 536870912;
          case 1073741824:
            return 1073741824;
          default:
            return a;
        }
      }
      function uc(a, b) {
        var c = a.pendingLanes;
        if (0 === c) return 0;
        var d = 0, e = a.suspendedLanes, f = a.pingedLanes, g = c & 268435455;
        if (0 !== g) {
          var h = g & ~e;
          0 !== h ? d = tc(h) : (f &= g, 0 !== f && (d = tc(f)));
        } else g = c & ~e, 0 !== g ? d = tc(g) : 0 !== f && (d = tc(f));
        if (0 === d) return 0;
        if (0 !== b && b !== d && 0 === (b & e) && (e = d & -d, f = b & -b, e >= f || 16 === e && 0 !== (f & 4194240))) return b;
        0 !== (d & 4) && (d |= c & 16);
        b = a.entangledLanes;
        if (0 !== b) for (a = a.entanglements, b &= d; 0 < b; ) c = 31 - oc(b), e = 1 << c, d |= a[c], b &= ~e;
        return d;
      }
      function vc(a, b) {
        switch (a) {
          case 1:
          case 2:
          case 4:
            return b + 250;
          case 8:
          case 16:
          case 32:
          case 64:
          case 128:
          case 256:
          case 512:
          case 1024:
          case 2048:
          case 4096:
          case 8192:
          case 16384:
          case 32768:
          case 65536:
          case 131072:
          case 262144:
          case 524288:
          case 1048576:
          case 2097152:
            return b + 5e3;
          case 4194304:
          case 8388608:
          case 16777216:
          case 33554432:
          case 67108864:
            return -1;
          case 134217728:
          case 268435456:
          case 536870912:
          case 1073741824:
            return -1;
          default:
            return -1;
        }
      }
      function wc(a, b) {
        for (var c = a.suspendedLanes, d = a.pingedLanes, e = a.expirationTimes, f = a.pendingLanes; 0 < f; ) {
          var g = 31 - oc(f), h = 1 << g, k = e[g];
          if (-1 === k) {
            if (0 === (h & c) || 0 !== (h & d)) e[g] = vc(h, b);
          } else k <= b && (a.expiredLanes |= h);
          f &= ~h;
        }
      }
      function xc(a) {
        a = a.pendingLanes & -1073741825;
        return 0 !== a ? a : a & 1073741824 ? 1073741824 : 0;
      }
      function yc() {
        var a = rc;
        rc <<= 1;
        0 === (rc & 4194240) && (rc = 64);
        return a;
      }
      function zc(a) {
        for (var b = [], c = 0; 31 > c; c++) b.push(a);
        return b;
      }
      function Ac(a, b, c) {
        a.pendingLanes |= b;
        536870912 !== b && (a.suspendedLanes = 0, a.pingedLanes = 0);
        a = a.eventTimes;
        b = 31 - oc(b);
        a[b] = c;
      }
      function Bc(a, b) {
        var c = a.pendingLanes & ~b;
        a.pendingLanes = b;
        a.suspendedLanes = 0;
        a.pingedLanes = 0;
        a.expiredLanes &= b;
        a.mutableReadLanes &= b;
        a.entangledLanes &= b;
        b = a.entanglements;
        var d = a.eventTimes;
        for (a = a.expirationTimes; 0 < c; ) {
          var e = 31 - oc(c), f = 1 << e;
          b[e] = 0;
          d[e] = -1;
          a[e] = -1;
          c &= ~f;
        }
      }
      function Cc(a, b) {
        var c = a.entangledLanes |= b;
        for (a = a.entanglements; c; ) {
          var d = 31 - oc(c), e = 1 << d;
          e & b | a[d] & b && (a[d] |= b);
          c &= ~e;
        }
      }
      var C = 0;
      function Dc(a) {
        a &= -a;
        return 1 < a ? 4 < a ? 0 !== (a & 268435455) ? 16 : 536870912 : 4 : 1;
      }
      var Ec;
      var Fc;
      var Gc;
      var Hc;
      var Ic;
      var Jc = false;
      var Kc = [];
      var Lc = null;
      var Mc = null;
      var Nc = null;
      var Oc = /* @__PURE__ */ new Map();
      var Pc = /* @__PURE__ */ new Map();
      var Qc = [];
      var Rc = "mousedown mouseup touchcancel touchend touchstart auxclick dblclick pointercancel pointerdown pointerup dragend dragstart drop compositionend compositionstart keydown keypress keyup input textInput copy cut paste click change contextmenu reset submit".split(" ");
      function Sc(a, b) {
        switch (a) {
          case "focusin":
          case "focusout":
            Lc = null;
            break;
          case "dragenter":
          case "dragleave":
            Mc = null;
            break;
          case "mouseover":
          case "mouseout":
            Nc = null;
            break;
          case "pointerover":
          case "pointerout":
            Oc.delete(b.pointerId);
            break;
          case "gotpointercapture":
          case "lostpointercapture":
            Pc.delete(b.pointerId);
        }
      }
      function Tc(a, b, c, d, e, f) {
        if (null === a || a.nativeEvent !== f) return a = { blockedOn: b, domEventName: c, eventSystemFlags: d, nativeEvent: f, targetContainers: [e] }, null !== b && (b = Cb(b), null !== b && Fc(b)), a;
        a.eventSystemFlags |= d;
        b = a.targetContainers;
        null !== e && -1 === b.indexOf(e) && b.push(e);
        return a;
      }
      function Uc(a, b, c, d, e) {
        switch (b) {
          case "focusin":
            return Lc = Tc(Lc, a, b, c, d, e), true;
          case "dragenter":
            return Mc = Tc(Mc, a, b, c, d, e), true;
          case "mouseover":
            return Nc = Tc(Nc, a, b, c, d, e), true;
          case "pointerover":
            var f = e.pointerId;
            Oc.set(f, Tc(Oc.get(f) || null, a, b, c, d, e));
            return true;
          case "gotpointercapture":
            return f = e.pointerId, Pc.set(f, Tc(Pc.get(f) || null, a, b, c, d, e)), true;
        }
        return false;
      }
      function Vc(a) {
        var b = Wc(a.target);
        if (null !== b) {
          var c = Vb(b);
          if (null !== c) {
            if (b = c.tag, 13 === b) {
              if (b = Wb(c), null !== b) {
                a.blockedOn = b;
                Ic(a.priority, function() {
                  Gc(c);
                });
                return;
              }
            } else if (3 === b && c.stateNode.current.memoizedState.isDehydrated) {
              a.blockedOn = 3 === c.tag ? c.stateNode.containerInfo : null;
              return;
            }
          }
        }
        a.blockedOn = null;
      }
      function Xc(a) {
        if (null !== a.blockedOn) return false;
        for (var b = a.targetContainers; 0 < b.length; ) {
          var c = Yc(a.domEventName, a.eventSystemFlags, b[0], a.nativeEvent);
          if (null === c) {
            c = a.nativeEvent;
            var d = new c.constructor(c.type, c);
            wb = d;
            c.target.dispatchEvent(d);
            wb = null;
          } else return b = Cb(c), null !== b && Fc(b), a.blockedOn = c, false;
          b.shift();
        }
        return true;
      }
      function Zc(a, b, c) {
        Xc(a) && c.delete(b);
      }
      function $c() {
        Jc = false;
        null !== Lc && Xc(Lc) && (Lc = null);
        null !== Mc && Xc(Mc) && (Mc = null);
        null !== Nc && Xc(Nc) && (Nc = null);
        Oc.forEach(Zc);
        Pc.forEach(Zc);
      }
      function ad(a, b) {
        a.blockedOn === b && (a.blockedOn = null, Jc || (Jc = true, ca.unstable_scheduleCallback(ca.unstable_NormalPriority, $c)));
      }
      function bd(a) {
        function b(b2) {
          return ad(b2, a);
        }
        if (0 < Kc.length) {
          ad(Kc[0], a);
          for (var c = 1; c < Kc.length; c++) {
            var d = Kc[c];
            d.blockedOn === a && (d.blockedOn = null);
          }
        }
        null !== Lc && ad(Lc, a);
        null !== Mc && ad(Mc, a);
        null !== Nc && ad(Nc, a);
        Oc.forEach(b);
        Pc.forEach(b);
        for (c = 0; c < Qc.length; c++) d = Qc[c], d.blockedOn === a && (d.blockedOn = null);
        for (; 0 < Qc.length && (c = Qc[0], null === c.blockedOn); ) Vc(c), null === c.blockedOn && Qc.shift();
      }
      var cd = ua.ReactCurrentBatchConfig;
      var dd = true;
      function ed(a, b, c, d) {
        var e = C, f = cd.transition;
        cd.transition = null;
        try {
          C = 1, fd(a, b, c, d);
        } finally {
          C = e, cd.transition = f;
        }
      }
      function gd(a, b, c, d) {
        var e = C, f = cd.transition;
        cd.transition = null;
        try {
          C = 4, fd(a, b, c, d);
        } finally {
          C = e, cd.transition = f;
        }
      }
      function fd(a, b, c, d) {
        if (dd) {
          var e = Yc(a, b, c, d);
          if (null === e) hd(a, b, d, id, c), Sc(a, d);
          else if (Uc(e, a, b, c, d)) d.stopPropagation();
          else if (Sc(a, d), b & 4 && -1 < Rc.indexOf(a)) {
            for (; null !== e; ) {
              var f = Cb(e);
              null !== f && Ec(f);
              f = Yc(a, b, c, d);
              null === f && hd(a, b, d, id, c);
              if (f === e) break;
              e = f;
            }
            null !== e && d.stopPropagation();
          } else hd(a, b, d, null, c);
        }
      }
      var id = null;
      function Yc(a, b, c, d) {
        id = null;
        a = xb(d);
        a = Wc(a);
        if (null !== a) if (b = Vb(a), null === b) a = null;
        else if (c = b.tag, 13 === c) {
          a = Wb(b);
          if (null !== a) return a;
          a = null;
        } else if (3 === c) {
          if (b.stateNode.current.memoizedState.isDehydrated) return 3 === b.tag ? b.stateNode.containerInfo : null;
          a = null;
        } else b !== a && (a = null);
        id = a;
        return null;
      }
      function jd(a) {
        switch (a) {
          case "cancel":
          case "click":
          case "close":
          case "contextmenu":
          case "copy":
          case "cut":
          case "auxclick":
          case "dblclick":
          case "dragend":
          case "dragstart":
          case "drop":
          case "focusin":
          case "focusout":
          case "input":
          case "invalid":
          case "keydown":
          case "keypress":
          case "keyup":
          case "mousedown":
          case "mouseup":
          case "paste":
          case "pause":
          case "play":
          case "pointercancel":
          case "pointerdown":
          case "pointerup":
          case "ratechange":
          case "reset":
          case "resize":
          case "seeked":
          case "submit":
          case "touchcancel":
          case "touchend":
          case "touchstart":
          case "volumechange":
          case "change":
          case "selectionchange":
          case "textInput":
          case "compositionstart":
          case "compositionend":
          case "compositionupdate":
          case "beforeblur":
          case "afterblur":
          case "beforeinput":
          case "blur":
          case "fullscreenchange":
          case "focus":
          case "hashchange":
          case "popstate":
          case "select":
          case "selectstart":
            return 1;
          case "drag":
          case "dragenter":
          case "dragexit":
          case "dragleave":
          case "dragover":
          case "mousemove":
          case "mouseout":
          case "mouseover":
          case "pointermove":
          case "pointerout":
          case "pointerover":
          case "scroll":
          case "toggle":
          case "touchmove":
          case "wheel":
          case "mouseenter":
          case "mouseleave":
          case "pointerenter":
          case "pointerleave":
            return 4;
          case "message":
            switch (ec()) {
              case fc:
                return 1;
              case gc:
                return 4;
              case hc:
              case ic:
                return 16;
              case jc:
                return 536870912;
              default:
                return 16;
            }
          default:
            return 16;
        }
      }
      var kd = null;
      var ld = null;
      var md = null;
      function nd() {
        if (md) return md;
        var a, b = ld, c = b.length, d, e = "value" in kd ? kd.value : kd.textContent, f = e.length;
        for (a = 0; a < c && b[a] === e[a]; a++) ;
        var g = c - a;
        for (d = 1; d <= g && b[c - d] === e[f - d]; d++) ;
        return md = e.slice(a, 1 < d ? 1 - d : void 0);
      }
      function od(a) {
        var b = a.keyCode;
        "charCode" in a ? (a = a.charCode, 0 === a && 13 === b && (a = 13)) : a = b;
        10 === a && (a = 13);
        return 32 <= a || 13 === a ? a : 0;
      }
      function pd() {
        return true;
      }
      function qd() {
        return false;
      }
      function rd(a) {
        function b(b2, d, e, f, g) {
          this._reactName = b2;
          this._targetInst = e;
          this.type = d;
          this.nativeEvent = f;
          this.target = g;
          this.currentTarget = null;
          for (var c in a) a.hasOwnProperty(c) && (b2 = a[c], this[c] = b2 ? b2(f) : f[c]);
          this.isDefaultPrevented = (null != f.defaultPrevented ? f.defaultPrevented : false === f.returnValue) ? pd : qd;
          this.isPropagationStopped = qd;
          return this;
        }
        A(b.prototype, { preventDefault: function() {
          this.defaultPrevented = true;
          var a2 = this.nativeEvent;
          a2 && (a2.preventDefault ? a2.preventDefault() : "unknown" !== typeof a2.returnValue && (a2.returnValue = false), this.isDefaultPrevented = pd);
        }, stopPropagation: function() {
          var a2 = this.nativeEvent;
          a2 && (a2.stopPropagation ? a2.stopPropagation() : "unknown" !== typeof a2.cancelBubble && (a2.cancelBubble = true), this.isPropagationStopped = pd);
        }, persist: function() {
        }, isPersistent: pd });
        return b;
      }
      var sd = { eventPhase: 0, bubbles: 0, cancelable: 0, timeStamp: function(a) {
        return a.timeStamp || Date.now();
      }, defaultPrevented: 0, isTrusted: 0 };
      var td = rd(sd);
      var ud = A({}, sd, { view: 0, detail: 0 });
      var vd = rd(ud);
      var wd;
      var xd;
      var yd;
      var Ad = A({}, ud, { screenX: 0, screenY: 0, clientX: 0, clientY: 0, pageX: 0, pageY: 0, ctrlKey: 0, shiftKey: 0, altKey: 0, metaKey: 0, getModifierState: zd, button: 0, buttons: 0, relatedTarget: function(a) {
        return void 0 === a.relatedTarget ? a.fromElement === a.srcElement ? a.toElement : a.fromElement : a.relatedTarget;
      }, movementX: function(a) {
        if ("movementX" in a) return a.movementX;
        a !== yd && (yd && "mousemove" === a.type ? (wd = a.screenX - yd.screenX, xd = a.screenY - yd.screenY) : xd = wd = 0, yd = a);
        return wd;
      }, movementY: function(a) {
        return "movementY" in a ? a.movementY : xd;
      } });
      var Bd = rd(Ad);
      var Cd = A({}, Ad, { dataTransfer: 0 });
      var Dd = rd(Cd);
      var Ed = A({}, ud, { relatedTarget: 0 });
      var Fd = rd(Ed);
      var Gd = A({}, sd, { animationName: 0, elapsedTime: 0, pseudoElement: 0 });
      var Hd = rd(Gd);
      var Id = A({}, sd, { clipboardData: function(a) {
        return "clipboardData" in a ? a.clipboardData : window.clipboardData;
      } });
      var Jd = rd(Id);
      var Kd = A({}, sd, { data: 0 });
      var Ld = rd(Kd);
      var Md = {
        Esc: "Escape",
        Spacebar: " ",
        Left: "ArrowLeft",
        Up: "ArrowUp",
        Right: "ArrowRight",
        Down: "ArrowDown",
        Del: "Delete",
        Win: "OS",
        Menu: "ContextMenu",
        Apps: "ContextMenu",
        Scroll: "ScrollLock",
        MozPrintableKey: "Unidentified"
      };
      var Nd = {
        8: "Backspace",
        9: "Tab",
        12: "Clear",
        13: "Enter",
        16: "Shift",
        17: "Control",
        18: "Alt",
        19: "Pause",
        20: "CapsLock",
        27: "Escape",
        32: " ",
        33: "PageUp",
        34: "PageDown",
        35: "End",
        36: "Home",
        37: "ArrowLeft",
        38: "ArrowUp",
        39: "ArrowRight",
        40: "ArrowDown",
        45: "Insert",
        46: "Delete",
        112: "F1",
        113: "F2",
        114: "F3",
        115: "F4",
        116: "F5",
        117: "F6",
        118: "F7",
        119: "F8",
        120: "F9",
        121: "F10",
        122: "F11",
        123: "F12",
        144: "NumLock",
        145: "ScrollLock",
        224: "Meta"
      };
      var Od = { Alt: "altKey", Control: "ctrlKey", Meta: "metaKey", Shift: "shiftKey" };
      function Pd(a) {
        var b = this.nativeEvent;
        return b.getModifierState ? b.getModifierState(a) : (a = Od[a]) ? !!b[a] : false;
      }
      function zd() {
        return Pd;
      }
      var Qd = A({}, ud, { key: function(a) {
        if (a.key) {
          var b = Md[a.key] || a.key;
          if ("Unidentified" !== b) return b;
        }
        return "keypress" === a.type ? (a = od(a), 13 === a ? "Enter" : String.fromCharCode(a)) : "keydown" === a.type || "keyup" === a.type ? Nd[a.keyCode] || "Unidentified" : "";
      }, code: 0, location: 0, ctrlKey: 0, shiftKey: 0, altKey: 0, metaKey: 0, repeat: 0, locale: 0, getModifierState: zd, charCode: function(a) {
        return "keypress" === a.type ? od(a) : 0;
      }, keyCode: function(a) {
        return "keydown" === a.type || "keyup" === a.type ? a.keyCode : 0;
      }, which: function(a) {
        return "keypress" === a.type ? od(a) : "keydown" === a.type || "keyup" === a.type ? a.keyCode : 0;
      } });
      var Rd = rd(Qd);
      var Sd = A({}, Ad, { pointerId: 0, width: 0, height: 0, pressure: 0, tangentialPressure: 0, tiltX: 0, tiltY: 0, twist: 0, pointerType: 0, isPrimary: 0 });
      var Td = rd(Sd);
      var Ud = A({}, ud, { touches: 0, targetTouches: 0, changedTouches: 0, altKey: 0, metaKey: 0, ctrlKey: 0, shiftKey: 0, getModifierState: zd });
      var Vd = rd(Ud);
      var Wd = A({}, sd, { propertyName: 0, elapsedTime: 0, pseudoElement: 0 });
      var Xd = rd(Wd);
      var Yd = A({}, Ad, {
        deltaX: function(a) {
          return "deltaX" in a ? a.deltaX : "wheelDeltaX" in a ? -a.wheelDeltaX : 0;
        },
        deltaY: function(a) {
          return "deltaY" in a ? a.deltaY : "wheelDeltaY" in a ? -a.wheelDeltaY : "wheelDelta" in a ? -a.wheelDelta : 0;
        },
        deltaZ: 0,
        deltaMode: 0
      });
      var Zd = rd(Yd);
      var $d = [9, 13, 27, 32];
      var ae = ia && "CompositionEvent" in window;
      var be = null;
      ia && "documentMode" in document && (be = document.documentMode);
      var ce = ia && "TextEvent" in window && !be;
      var de = ia && (!ae || be && 8 < be && 11 >= be);
      var ee = String.fromCharCode(32);
      var fe = false;
      function ge(a, b) {
        switch (a) {
          case "keyup":
            return -1 !== $d.indexOf(b.keyCode);
          case "keydown":
            return 229 !== b.keyCode;
          case "keypress":
          case "mousedown":
          case "focusout":
            return true;
          default:
            return false;
        }
      }
      function he(a) {
        a = a.detail;
        return "object" === typeof a && "data" in a ? a.data : null;
      }
      var ie = false;
      function je(a, b) {
        switch (a) {
          case "compositionend":
            return he(b);
          case "keypress":
            if (32 !== b.which) return null;
            fe = true;
            return ee;
          case "textInput":
            return a = b.data, a === ee && fe ? null : a;
          default:
            return null;
        }
      }
      function ke(a, b) {
        if (ie) return "compositionend" === a || !ae && ge(a, b) ? (a = nd(), md = ld = kd = null, ie = false, a) : null;
        switch (a) {
          case "paste":
            return null;
          case "keypress":
            if (!(b.ctrlKey || b.altKey || b.metaKey) || b.ctrlKey && b.altKey) {
              if (b.char && 1 < b.char.length) return b.char;
              if (b.which) return String.fromCharCode(b.which);
            }
            return null;
          case "compositionend":
            return de && "ko" !== b.locale ? null : b.data;
          default:
            return null;
        }
      }
      var le = { color: true, date: true, datetime: true, "datetime-local": true, email: true, month: true, number: true, password: true, range: true, search: true, tel: true, text: true, time: true, url: true, week: true };
      function me(a) {
        var b = a && a.nodeName && a.nodeName.toLowerCase();
        return "input" === b ? !!le[a.type] : "textarea" === b ? true : false;
      }
      function ne(a, b, c, d) {
        Eb(d);
        b = oe(b, "onChange");
        0 < b.length && (c = new td("onChange", "change", null, c, d), a.push({ event: c, listeners: b }));
      }
      var pe = null;
      var qe = null;
      function re(a) {
        se(a, 0);
      }
      function te(a) {
        var b = ue(a);
        if (Wa(b)) return a;
      }
      function ve(a, b) {
        if ("change" === a) return b;
      }
      var we = false;
      if (ia) {
        if (ia) {
          ye = "oninput" in document;
          if (!ye) {
            ze = document.createElement("div");
            ze.setAttribute("oninput", "return;");
            ye = "function" === typeof ze.oninput;
          }
          xe = ye;
        } else xe = false;
        we = xe && (!document.documentMode || 9 < document.documentMode);
      }
      var xe;
      var ye;
      var ze;
      function Ae() {
        pe && (pe.detachEvent("onpropertychange", Be), qe = pe = null);
      }
      function Be(a) {
        if ("value" === a.propertyName && te(qe)) {
          var b = [];
          ne(b, qe, a, xb(a));
          Jb(re, b);
        }
      }
      function Ce(a, b, c) {
        "focusin" === a ? (Ae(), pe = b, qe = c, pe.attachEvent("onpropertychange", Be)) : "focusout" === a && Ae();
      }
      function De(a) {
        if ("selectionchange" === a || "keyup" === a || "keydown" === a) return te(qe);
      }
      function Ee(a, b) {
        if ("click" === a) return te(b);
      }
      function Fe(a, b) {
        if ("input" === a || "change" === a) return te(b);
      }
      function Ge(a, b) {
        return a === b && (0 !== a || 1 / a === 1 / b) || a !== a && b !== b;
      }
      var He = "function" === typeof Object.is ? Object.is : Ge;
      function Ie(a, b) {
        if (He(a, b)) return true;
        if ("object" !== typeof a || null === a || "object" !== typeof b || null === b) return false;
        var c = Object.keys(a), d = Object.keys(b);
        if (c.length !== d.length) return false;
        for (d = 0; d < c.length; d++) {
          var e = c[d];
          if (!ja.call(b, e) || !He(a[e], b[e])) return false;
        }
        return true;
      }
      function Je(a) {
        for (; a && a.firstChild; ) a = a.firstChild;
        return a;
      }
      function Ke(a, b) {
        var c = Je(a);
        a = 0;
        for (var d; c; ) {
          if (3 === c.nodeType) {
            d = a + c.textContent.length;
            if (a <= b && d >= b) return { node: c, offset: b - a };
            a = d;
          }
          a: {
            for (; c; ) {
              if (c.nextSibling) {
                c = c.nextSibling;
                break a;
              }
              c = c.parentNode;
            }
            c = void 0;
          }
          c = Je(c);
        }
      }
      function Le(a, b) {
        return a && b ? a === b ? true : a && 3 === a.nodeType ? false : b && 3 === b.nodeType ? Le(a, b.parentNode) : "contains" in a ? a.contains(b) : a.compareDocumentPosition ? !!(a.compareDocumentPosition(b) & 16) : false : false;
      }
      function Me() {
        for (var a = window, b = Xa(); b instanceof a.HTMLIFrameElement; ) {
          try {
            var c = "string" === typeof b.contentWindow.location.href;
          } catch (d) {
            c = false;
          }
          if (c) a = b.contentWindow;
          else break;
          b = Xa(a.document);
        }
        return b;
      }
      function Ne(a) {
        var b = a && a.nodeName && a.nodeName.toLowerCase();
        return b && ("input" === b && ("text" === a.type || "search" === a.type || "tel" === a.type || "url" === a.type || "password" === a.type) || "textarea" === b || "true" === a.contentEditable);
      }
      function Oe(a) {
        var b = Me(), c = a.focusedElem, d = a.selectionRange;
        if (b !== c && c && c.ownerDocument && Le(c.ownerDocument.documentElement, c)) {
          if (null !== d && Ne(c)) {
            if (b = d.start, a = d.end, void 0 === a && (a = b), "selectionStart" in c) c.selectionStart = b, c.selectionEnd = Math.min(a, c.value.length);
            else if (a = (b = c.ownerDocument || document) && b.defaultView || window, a.getSelection) {
              a = a.getSelection();
              var e = c.textContent.length, f = Math.min(d.start, e);
              d = void 0 === d.end ? f : Math.min(d.end, e);
              !a.extend && f > d && (e = d, d = f, f = e);
              e = Ke(c, f);
              var g = Ke(
                c,
                d
              );
              e && g && (1 !== a.rangeCount || a.anchorNode !== e.node || a.anchorOffset !== e.offset || a.focusNode !== g.node || a.focusOffset !== g.offset) && (b = b.createRange(), b.setStart(e.node, e.offset), a.removeAllRanges(), f > d ? (a.addRange(b), a.extend(g.node, g.offset)) : (b.setEnd(g.node, g.offset), a.addRange(b)));
            }
          }
          b = [];
          for (a = c; a = a.parentNode; ) 1 === a.nodeType && b.push({ element: a, left: a.scrollLeft, top: a.scrollTop });
          "function" === typeof c.focus && c.focus();
          for (c = 0; c < b.length; c++) a = b[c], a.element.scrollLeft = a.left, a.element.scrollTop = a.top;
        }
      }
      var Pe = ia && "documentMode" in document && 11 >= document.documentMode;
      var Qe = null;
      var Re = null;
      var Se = null;
      var Te = false;
      function Ue(a, b, c) {
        var d = c.window === c ? c.document : 9 === c.nodeType ? c : c.ownerDocument;
        Te || null == Qe || Qe !== Xa(d) || (d = Qe, "selectionStart" in d && Ne(d) ? d = { start: d.selectionStart, end: d.selectionEnd } : (d = (d.ownerDocument && d.ownerDocument.defaultView || window).getSelection(), d = { anchorNode: d.anchorNode, anchorOffset: d.anchorOffset, focusNode: d.focusNode, focusOffset: d.focusOffset }), Se && Ie(Se, d) || (Se = d, d = oe(Re, "onSelect"), 0 < d.length && (b = new td("onSelect", "select", null, b, c), a.push({ event: b, listeners: d }), b.target = Qe)));
      }
      function Ve(a, b) {
        var c = {};
        c[a.toLowerCase()] = b.toLowerCase();
        c["Webkit" + a] = "webkit" + b;
        c["Moz" + a] = "moz" + b;
        return c;
      }
      var We = { animationend: Ve("Animation", "AnimationEnd"), animationiteration: Ve("Animation", "AnimationIteration"), animationstart: Ve("Animation", "AnimationStart"), transitionend: Ve("Transition", "TransitionEnd") };
      var Xe = {};
      var Ye = {};
      ia && (Ye = document.createElement("div").style, "AnimationEvent" in window || (delete We.animationend.animation, delete We.animationiteration.animation, delete We.animationstart.animation), "TransitionEvent" in window || delete We.transitionend.transition);
      function Ze(a) {
        if (Xe[a]) return Xe[a];
        if (!We[a]) return a;
        var b = We[a], c;
        for (c in b) if (b.hasOwnProperty(c) && c in Ye) return Xe[a] = b[c];
        return a;
      }
      var $e = Ze("animationend");
      var af = Ze("animationiteration");
      var bf = Ze("animationstart");
      var cf = Ze("transitionend");
      var df = /* @__PURE__ */ new Map();
      var ef = "abort auxClick cancel canPlay canPlayThrough click close contextMenu copy cut drag dragEnd dragEnter dragExit dragLeave dragOver dragStart drop durationChange emptied encrypted ended error gotPointerCapture input invalid keyDown keyPress keyUp load loadedData loadedMetadata loadStart lostPointerCapture mouseDown mouseMove mouseOut mouseOver mouseUp paste pause play playing pointerCancel pointerDown pointerMove pointerOut pointerOver pointerUp progress rateChange reset resize seeked seeking stalled submit suspend timeUpdate touchCancel touchEnd touchStart volumeChange scroll toggle touchMove waiting wheel".split(" ");
      function ff(a, b) {
        df.set(a, b);
        fa(b, [a]);
      }
      for (gf = 0; gf < ef.length; gf++) {
        hf = ef[gf], jf = hf.toLowerCase(), kf = hf[0].toUpperCase() + hf.slice(1);
        ff(jf, "on" + kf);
      }
      var hf;
      var jf;
      var kf;
      var gf;
      ff($e, "onAnimationEnd");
      ff(af, "onAnimationIteration");
      ff(bf, "onAnimationStart");
      ff("dblclick", "onDoubleClick");
      ff("focusin", "onFocus");
      ff("focusout", "onBlur");
      ff(cf, "onTransitionEnd");
      ha("onMouseEnter", ["mouseout", "mouseover"]);
      ha("onMouseLeave", ["mouseout", "mouseover"]);
      ha("onPointerEnter", ["pointerout", "pointerover"]);
      ha("onPointerLeave", ["pointerout", "pointerover"]);
      fa("onChange", "change click focusin focusout input keydown keyup selectionchange".split(" "));
      fa("onSelect", "focusout contextmenu dragend focusin keydown keyup mousedown mouseup selectionchange".split(" "));
      fa("onBeforeInput", ["compositionend", "keypress", "textInput", "paste"]);
      fa("onCompositionEnd", "compositionend focusout keydown keypress keyup mousedown".split(" "));
      fa("onCompositionStart", "compositionstart focusout keydown keypress keyup mousedown".split(" "));
      fa("onCompositionUpdate", "compositionupdate focusout keydown keypress keyup mousedown".split(" "));
      var lf = "abort canplay canplaythrough durationchange emptied encrypted ended error loadeddata loadedmetadata loadstart pause play playing progress ratechange resize seeked seeking stalled suspend timeupdate volumechange waiting".split(" ");
      var mf = new Set("cancel close invalid load scroll toggle".split(" ").concat(lf));
      function nf(a, b, c) {
        var d = a.type || "unknown-event";
        a.currentTarget = c;
        Ub(d, b, void 0, a);
        a.currentTarget = null;
      }
      function se(a, b) {
        b = 0 !== (b & 4);
        for (var c = 0; c < a.length; c++) {
          var d = a[c], e = d.event;
          d = d.listeners;
          a: {
            var f = void 0;
            if (b) for (var g = d.length - 1; 0 <= g; g--) {
              var h = d[g], k = h.instance, l = h.currentTarget;
              h = h.listener;
              if (k !== f && e.isPropagationStopped()) break a;
              nf(e, h, l);
              f = k;
            }
            else for (g = 0; g < d.length; g++) {
              h = d[g];
              k = h.instance;
              l = h.currentTarget;
              h = h.listener;
              if (k !== f && e.isPropagationStopped()) break a;
              nf(e, h, l);
              f = k;
            }
          }
        }
        if (Qb) throw a = Rb, Qb = false, Rb = null, a;
      }
      function D(a, b) {
        var c = b[of];
        void 0 === c && (c = b[of] = /* @__PURE__ */ new Set());
        var d = a + "__bubble";
        c.has(d) || (pf(b, a, 2, false), c.add(d));
      }
      function qf(a, b, c) {
        var d = 0;
        b && (d |= 4);
        pf(c, a, d, b);
      }
      var rf = "_reactListening" + Math.random().toString(36).slice(2);
      function sf(a) {
        if (!a[rf]) {
          a[rf] = true;
          da.forEach(function(b2) {
            "selectionchange" !== b2 && (mf.has(b2) || qf(b2, false, a), qf(b2, true, a));
          });
          var b = 9 === a.nodeType ? a : a.ownerDocument;
          null === b || b[rf] || (b[rf] = true, qf("selectionchange", false, b));
        }
      }
      function pf(a, b, c, d) {
        switch (jd(b)) {
          case 1:
            var e = ed;
            break;
          case 4:
            e = gd;
            break;
          default:
            e = fd;
        }
        c = e.bind(null, b, c, a);
        e = void 0;
        !Lb || "touchstart" !== b && "touchmove" !== b && "wheel" !== b || (e = true);
        d ? void 0 !== e ? a.addEventListener(b, c, { capture: true, passive: e }) : a.addEventListener(b, c, true) : void 0 !== e ? a.addEventListener(b, c, { passive: e }) : a.addEventListener(b, c, false);
      }
      function hd(a, b, c, d, e) {
        var f = d;
        if (0 === (b & 1) && 0 === (b & 2) && null !== d) a: for (; ; ) {
          if (null === d) return;
          var g = d.tag;
          if (3 === g || 4 === g) {
            var h = d.stateNode.containerInfo;
            if (h === e || 8 === h.nodeType && h.parentNode === e) break;
            if (4 === g) for (g = d.return; null !== g; ) {
              var k = g.tag;
              if (3 === k || 4 === k) {
                if (k = g.stateNode.containerInfo, k === e || 8 === k.nodeType && k.parentNode === e) return;
              }
              g = g.return;
            }
            for (; null !== h; ) {
              g = Wc(h);
              if (null === g) return;
              k = g.tag;
              if (5 === k || 6 === k) {
                d = f = g;
                continue a;
              }
              h = h.parentNode;
            }
          }
          d = d.return;
        }
        Jb(function() {
          var d2 = f, e2 = xb(c), g2 = [];
          a: {
            var h2 = df.get(a);
            if (void 0 !== h2) {
              var k2 = td, n = a;
              switch (a) {
                case "keypress":
                  if (0 === od(c)) break a;
                case "keydown":
                case "keyup":
                  k2 = Rd;
                  break;
                case "focusin":
                  n = "focus";
                  k2 = Fd;
                  break;
                case "focusout":
                  n = "blur";
                  k2 = Fd;
                  break;
                case "beforeblur":
                case "afterblur":
                  k2 = Fd;
                  break;
                case "click":
                  if (2 === c.button) break a;
                case "auxclick":
                case "dblclick":
                case "mousedown":
                case "mousemove":
                case "mouseup":
                case "mouseout":
                case "mouseover":
                case "contextmenu":
                  k2 = Bd;
                  break;
                case "drag":
                case "dragend":
                case "dragenter":
                case "dragexit":
                case "dragleave":
                case "dragover":
                case "dragstart":
                case "drop":
                  k2 = Dd;
                  break;
                case "touchcancel":
                case "touchend":
                case "touchmove":
                case "touchstart":
                  k2 = Vd;
                  break;
                case $e:
                case af:
                case bf:
                  k2 = Hd;
                  break;
                case cf:
                  k2 = Xd;
                  break;
                case "scroll":
                  k2 = vd;
                  break;
                case "wheel":
                  k2 = Zd;
                  break;
                case "copy":
                case "cut":
                case "paste":
                  k2 = Jd;
                  break;
                case "gotpointercapture":
                case "lostpointercapture":
                case "pointercancel":
                case "pointerdown":
                case "pointermove":
                case "pointerout":
                case "pointerover":
                case "pointerup":
                  k2 = Td;
              }
              var t = 0 !== (b & 4), J = !t && "scroll" === a, x = t ? null !== h2 ? h2 + "Capture" : null : h2;
              t = [];
              for (var w = d2, u; null !== w; ) {
                u = w;
                var F = u.stateNode;
                5 === u.tag && null !== F && (u = F, null !== x && (F = Kb(w, x), null != F && t.push(tf(w, F, u))));
                if (J) break;
                w = w.return;
              }
              0 < t.length && (h2 = new k2(h2, n, null, c, e2), g2.push({ event: h2, listeners: t }));
            }
          }
          if (0 === (b & 7)) {
            a: {
              h2 = "mouseover" === a || "pointerover" === a;
              k2 = "mouseout" === a || "pointerout" === a;
              if (h2 && c !== wb && (n = c.relatedTarget || c.fromElement) && (Wc(n) || n[uf])) break a;
              if (k2 || h2) {
                h2 = e2.window === e2 ? e2 : (h2 = e2.ownerDocument) ? h2.defaultView || h2.parentWindow : window;
                if (k2) {
                  if (n = c.relatedTarget || c.toElement, k2 = d2, n = n ? Wc(n) : null, null !== n && (J = Vb(n), n !== J || 5 !== n.tag && 6 !== n.tag)) n = null;
                } else k2 = null, n = d2;
                if (k2 !== n) {
                  t = Bd;
                  F = "onMouseLeave";
                  x = "onMouseEnter";
                  w = "mouse";
                  if ("pointerout" === a || "pointerover" === a) t = Td, F = "onPointerLeave", x = "onPointerEnter", w = "pointer";
                  J = null == k2 ? h2 : ue(k2);
                  u = null == n ? h2 : ue(n);
                  h2 = new t(F, w + "leave", k2, c, e2);
                  h2.target = J;
                  h2.relatedTarget = u;
                  F = null;
                  Wc(e2) === d2 && (t = new t(x, w + "enter", n, c, e2), t.target = u, t.relatedTarget = J, F = t);
                  J = F;
                  if (k2 && n) b: {
                    t = k2;
                    x = n;
                    w = 0;
                    for (u = t; u; u = vf(u)) w++;
                    u = 0;
                    for (F = x; F; F = vf(F)) u++;
                    for (; 0 < w - u; ) t = vf(t), w--;
                    for (; 0 < u - w; ) x = vf(x), u--;
                    for (; w--; ) {
                      if (t === x || null !== x && t === x.alternate) break b;
                      t = vf(t);
                      x = vf(x);
                    }
                    t = null;
                  }
                  else t = null;
                  null !== k2 && wf(g2, h2, k2, t, false);
                  null !== n && null !== J && wf(g2, J, n, t, true);
                }
              }
            }
            a: {
              h2 = d2 ? ue(d2) : window;
              k2 = h2.nodeName && h2.nodeName.toLowerCase();
              if ("select" === k2 || "input" === k2 && "file" === h2.type) var na = ve;
              else if (me(h2)) if (we) na = Fe;
              else {
                na = De;
                var xa = Ce;
              }
              else (k2 = h2.nodeName) && "input" === k2.toLowerCase() && ("checkbox" === h2.type || "radio" === h2.type) && (na = Ee);
              if (na && (na = na(a, d2))) {
                ne(g2, na, c, e2);
                break a;
              }
              xa && xa(a, h2, d2);
              "focusout" === a && (xa = h2._wrapperState) && xa.controlled && "number" === h2.type && cb(h2, "number", h2.value);
            }
            xa = d2 ? ue(d2) : window;
            switch (a) {
              case "focusin":
                if (me(xa) || "true" === xa.contentEditable) Qe = xa, Re = d2, Se = null;
                break;
              case "focusout":
                Se = Re = Qe = null;
                break;
              case "mousedown":
                Te = true;
                break;
              case "contextmenu":
              case "mouseup":
              case "dragend":
                Te = false;
                Ue(g2, c, e2);
                break;
              case "selectionchange":
                if (Pe) break;
              case "keydown":
              case "keyup":
                Ue(g2, c, e2);
            }
            var $a;
            if (ae) b: {
              switch (a) {
                case "compositionstart":
                  var ba = "onCompositionStart";
                  break b;
                case "compositionend":
                  ba = "onCompositionEnd";
                  break b;
                case "compositionupdate":
                  ba = "onCompositionUpdate";
                  break b;
              }
              ba = void 0;
            }
            else ie ? ge(a, c) && (ba = "onCompositionEnd") : "keydown" === a && 229 === c.keyCode && (ba = "onCompositionStart");
            ba && (de && "ko" !== c.locale && (ie || "onCompositionStart" !== ba ? "onCompositionEnd" === ba && ie && ($a = nd()) : (kd = e2, ld = "value" in kd ? kd.value : kd.textContent, ie = true)), xa = oe(d2, ba), 0 < xa.length && (ba = new Ld(ba, a, null, c, e2), g2.push({ event: ba, listeners: xa }), $a ? ba.data = $a : ($a = he(c), null !== $a && (ba.data = $a))));
            if ($a = ce ? je(a, c) : ke(a, c)) d2 = oe(d2, "onBeforeInput"), 0 < d2.length && (e2 = new Ld("onBeforeInput", "beforeinput", null, c, e2), g2.push({ event: e2, listeners: d2 }), e2.data = $a);
          }
          se(g2, b);
        });
      }
      function tf(a, b, c) {
        return { instance: a, listener: b, currentTarget: c };
      }
      function oe(a, b) {
        for (var c = b + "Capture", d = []; null !== a; ) {
          var e = a, f = e.stateNode;
          5 === e.tag && null !== f && (e = f, f = Kb(a, c), null != f && d.unshift(tf(a, f, e)), f = Kb(a, b), null != f && d.push(tf(a, f, e)));
          a = a.return;
        }
        return d;
      }
      function vf(a) {
        if (null === a) return null;
        do
          a = a.return;
        while (a && 5 !== a.tag);
        return a ? a : null;
      }
      function wf(a, b, c, d, e) {
        for (var f = b._reactName, g = []; null !== c && c !== d; ) {
          var h = c, k = h.alternate, l = h.stateNode;
          if (null !== k && k === d) break;
          5 === h.tag && null !== l && (h = l, e ? (k = Kb(c, f), null != k && g.unshift(tf(c, k, h))) : e || (k = Kb(c, f), null != k && g.push(tf(c, k, h))));
          c = c.return;
        }
        0 !== g.length && a.push({ event: b, listeners: g });
      }
      var xf = /\r\n?/g;
      var yf = /\u0000|\uFFFD/g;
      function zf(a) {
        return ("string" === typeof a ? a : "" + a).replace(xf, "\n").replace(yf, "");
      }
      function Af(a, b, c) {
        b = zf(b);
        if (zf(a) !== b && c) throw Error(p(425));
      }
      function Bf() {
      }
      var Cf = null;
      var Df = null;
      function Ef(a, b) {
        return "textarea" === a || "noscript" === a || "string" === typeof b.children || "number" === typeof b.children || "object" === typeof b.dangerouslySetInnerHTML && null !== b.dangerouslySetInnerHTML && null != b.dangerouslySetInnerHTML.__html;
      }
      var Ff = "function" === typeof setTimeout ? setTimeout : void 0;
      var Gf = "function" === typeof clearTimeout ? clearTimeout : void 0;
      var Hf = "function" === typeof Promise ? Promise : void 0;
      var Jf = "function" === typeof queueMicrotask ? queueMicrotask : "undefined" !== typeof Hf ? function(a) {
        return Hf.resolve(null).then(a).catch(If);
      } : Ff;
      function If(a) {
        setTimeout(function() {
          throw a;
        });
      }
      function Kf(a, b) {
        var c = b, d = 0;
        do {
          var e = c.nextSibling;
          a.removeChild(c);
          if (e && 8 === e.nodeType) if (c = e.data, "/$" === c) {
            if (0 === d) {
              a.removeChild(e);
              bd(b);
              return;
            }
            d--;
          } else "$" !== c && "$?" !== c && "$!" !== c || d++;
          c = e;
        } while (c);
        bd(b);
      }
      function Lf(a) {
        for (; null != a; a = a.nextSibling) {
          var b = a.nodeType;
          if (1 === b || 3 === b) break;
          if (8 === b) {
            b = a.data;
            if ("$" === b || "$!" === b || "$?" === b) break;
            if ("/$" === b) return null;
          }
        }
        return a;
      }
      function Mf(a) {
        a = a.previousSibling;
        for (var b = 0; a; ) {
          if (8 === a.nodeType) {
            var c = a.data;
            if ("$" === c || "$!" === c || "$?" === c) {
              if (0 === b) return a;
              b--;
            } else "/$" === c && b++;
          }
          a = a.previousSibling;
        }
        return null;
      }
      var Nf = Math.random().toString(36).slice(2);
      var Of = "__reactFiber$" + Nf;
      var Pf = "__reactProps$" + Nf;
      var uf = "__reactContainer$" + Nf;
      var of = "__reactEvents$" + Nf;
      var Qf = "__reactListeners$" + Nf;
      var Rf = "__reactHandles$" + Nf;
      function Wc(a) {
        var b = a[Of];
        if (b) return b;
        for (var c = a.parentNode; c; ) {
          if (b = c[uf] || c[Of]) {
            c = b.alternate;
            if (null !== b.child || null !== c && null !== c.child) for (a = Mf(a); null !== a; ) {
              if (c = a[Of]) return c;
              a = Mf(a);
            }
            return b;
          }
          a = c;
          c = a.parentNode;
        }
        return null;
      }
      function Cb(a) {
        a = a[Of] || a[uf];
        return !a || 5 !== a.tag && 6 !== a.tag && 13 !== a.tag && 3 !== a.tag ? null : a;
      }
      function ue(a) {
        if (5 === a.tag || 6 === a.tag) return a.stateNode;
        throw Error(p(33));
      }
      function Db(a) {
        return a[Pf] || null;
      }
      var Sf = [];
      var Tf = -1;
      function Uf(a) {
        return { current: a };
      }
      function E(a) {
        0 > Tf || (a.current = Sf[Tf], Sf[Tf] = null, Tf--);
      }
      function G(a, b) {
        Tf++;
        Sf[Tf] = a.current;
        a.current = b;
      }
      var Vf = {};
      var H = Uf(Vf);
      var Wf = Uf(false);
      var Xf = Vf;
      function Yf(a, b) {
        var c = a.type.contextTypes;
        if (!c) return Vf;
        var d = a.stateNode;
        if (d && d.__reactInternalMemoizedUnmaskedChildContext === b) return d.__reactInternalMemoizedMaskedChildContext;
        var e = {}, f;
        for (f in c) e[f] = b[f];
        d && (a = a.stateNode, a.__reactInternalMemoizedUnmaskedChildContext = b, a.__reactInternalMemoizedMaskedChildContext = e);
        return e;
      }
      function Zf(a) {
        a = a.childContextTypes;
        return null !== a && void 0 !== a;
      }
      function $f() {
        E(Wf);
        E(H);
      }
      function ag(a, b, c) {
        if (H.current !== Vf) throw Error(p(168));
        G(H, b);
        G(Wf, c);
      }
      function bg(a, b, c) {
        var d = a.stateNode;
        b = b.childContextTypes;
        if ("function" !== typeof d.getChildContext) return c;
        d = d.getChildContext();
        for (var e in d) if (!(e in b)) throw Error(p(108, Ra(a) || "Unknown", e));
        return A({}, c, d);
      }
      function cg(a) {
        a = (a = a.stateNode) && a.__reactInternalMemoizedMergedChildContext || Vf;
        Xf = H.current;
        G(H, a);
        G(Wf, Wf.current);
        return true;
      }
      function dg(a, b, c) {
        var d = a.stateNode;
        if (!d) throw Error(p(169));
        c ? (a = bg(a, b, Xf), d.__reactInternalMemoizedMergedChildContext = a, E(Wf), E(H), G(H, a)) : E(Wf);
        G(Wf, c);
      }
      var eg = null;
      var fg = false;
      var gg = false;
      function hg(a) {
        null === eg ? eg = [a] : eg.push(a);
      }
      function ig(a) {
        fg = true;
        hg(a);
      }
      function jg() {
        if (!gg && null !== eg) {
          gg = true;
          var a = 0, b = C;
          try {
            var c = eg;
            for (C = 1; a < c.length; a++) {
              var d = c[a];
              do
                d = d(true);
              while (null !== d);
            }
            eg = null;
            fg = false;
          } catch (e) {
            throw null !== eg && (eg = eg.slice(a + 1)), ac(fc, jg), e;
          } finally {
            C = b, gg = false;
          }
        }
        return null;
      }
      var kg = [];
      var lg = 0;
      var mg = null;
      var ng = 0;
      var og = [];
      var pg = 0;
      var qg = null;
      var rg = 1;
      var sg = "";
      function tg(a, b) {
        kg[lg++] = ng;
        kg[lg++] = mg;
        mg = a;
        ng = b;
      }
      function ug(a, b, c) {
        og[pg++] = rg;
        og[pg++] = sg;
        og[pg++] = qg;
        qg = a;
        var d = rg;
        a = sg;
        var e = 32 - oc(d) - 1;
        d &= ~(1 << e);
        c += 1;
        var f = 32 - oc(b) + e;
        if (30 < f) {
          var g = e - e % 5;
          f = (d & (1 << g) - 1).toString(32);
          d >>= g;
          e -= g;
          rg = 1 << 32 - oc(b) + e | c << e | d;
          sg = f + a;
        } else rg = 1 << f | c << e | d, sg = a;
      }
      function vg(a) {
        null !== a.return && (tg(a, 1), ug(a, 1, 0));
      }
      function wg(a) {
        for (; a === mg; ) mg = kg[--lg], kg[lg] = null, ng = kg[--lg], kg[lg] = null;
        for (; a === qg; ) qg = og[--pg], og[pg] = null, sg = og[--pg], og[pg] = null, rg = og[--pg], og[pg] = null;
      }
      var xg = null;
      var yg = null;
      var I = false;
      var zg = null;
      function Ag(a, b) {
        var c = Bg(5, null, null, 0);
        c.elementType = "DELETED";
        c.stateNode = b;
        c.return = a;
        b = a.deletions;
        null === b ? (a.deletions = [c], a.flags |= 16) : b.push(c);
      }
      function Cg(a, b) {
        switch (a.tag) {
          case 5:
            var c = a.type;
            b = 1 !== b.nodeType || c.toLowerCase() !== b.nodeName.toLowerCase() ? null : b;
            return null !== b ? (a.stateNode = b, xg = a, yg = Lf(b.firstChild), true) : false;
          case 6:
            return b = "" === a.pendingProps || 3 !== b.nodeType ? null : b, null !== b ? (a.stateNode = b, xg = a, yg = null, true) : false;
          case 13:
            return b = 8 !== b.nodeType ? null : b, null !== b ? (c = null !== qg ? { id: rg, overflow: sg } : null, a.memoizedState = { dehydrated: b, treeContext: c, retryLane: 1073741824 }, c = Bg(18, null, null, 0), c.stateNode = b, c.return = a, a.child = c, xg = a, yg = null, true) : false;
          default:
            return false;
        }
      }
      function Dg(a) {
        return 0 !== (a.mode & 1) && 0 === (a.flags & 128);
      }
      function Eg(a) {
        if (I) {
          var b = yg;
          if (b) {
            var c = b;
            if (!Cg(a, b)) {
              if (Dg(a)) throw Error(p(418));
              b = Lf(c.nextSibling);
              var d = xg;
              b && Cg(a, b) ? Ag(d, c) : (a.flags = a.flags & -4097 | 2, I = false, xg = a);
            }
          } else {
            if (Dg(a)) throw Error(p(418));
            a.flags = a.flags & -4097 | 2;
            I = false;
            xg = a;
          }
        }
      }
      function Fg(a) {
        for (a = a.return; null !== a && 5 !== a.tag && 3 !== a.tag && 13 !== a.tag; ) a = a.return;
        xg = a;
      }
      function Gg(a) {
        if (a !== xg) return false;
        if (!I) return Fg(a), I = true, false;
        var b;
        (b = 3 !== a.tag) && !(b = 5 !== a.tag) && (b = a.type, b = "head" !== b && "body" !== b && !Ef(a.type, a.memoizedProps));
        if (b && (b = yg)) {
          if (Dg(a)) throw Hg(), Error(p(418));
          for (; b; ) Ag(a, b), b = Lf(b.nextSibling);
        }
        Fg(a);
        if (13 === a.tag) {
          a = a.memoizedState;
          a = null !== a ? a.dehydrated : null;
          if (!a) throw Error(p(317));
          a: {
            a = a.nextSibling;
            for (b = 0; a; ) {
              if (8 === a.nodeType) {
                var c = a.data;
                if ("/$" === c) {
                  if (0 === b) {
                    yg = Lf(a.nextSibling);
                    break a;
                  }
                  b--;
                } else "$" !== c && "$!" !== c && "$?" !== c || b++;
              }
              a = a.nextSibling;
            }
            yg = null;
          }
        } else yg = xg ? Lf(a.stateNode.nextSibling) : null;
        return true;
      }
      function Hg() {
        for (var a = yg; a; ) a = Lf(a.nextSibling);
      }
      function Ig() {
        yg = xg = null;
        I = false;
      }
      function Jg(a) {
        null === zg ? zg = [a] : zg.push(a);
      }
      var Kg = ua.ReactCurrentBatchConfig;
      function Lg(a, b, c) {
        a = c.ref;
        if (null !== a && "function" !== typeof a && "object" !== typeof a) {
          if (c._owner) {
            c = c._owner;
            if (c) {
              if (1 !== c.tag) throw Error(p(309));
              var d = c.stateNode;
            }
            if (!d) throw Error(p(147, a));
            var e = d, f = "" + a;
            if (null !== b && null !== b.ref && "function" === typeof b.ref && b.ref._stringRef === f) return b.ref;
            b = function(a2) {
              var b2 = e.refs;
              null === a2 ? delete b2[f] : b2[f] = a2;
            };
            b._stringRef = f;
            return b;
          }
          if ("string" !== typeof a) throw Error(p(284));
          if (!c._owner) throw Error(p(290, a));
        }
        return a;
      }
      function Mg(a, b) {
        a = Object.prototype.toString.call(b);
        throw Error(p(31, "[object Object]" === a ? "object with keys {" + Object.keys(b).join(", ") + "}" : a));
      }
      function Ng(a) {
        var b = a._init;
        return b(a._payload);
      }
      function Og(a) {
        function b(b2, c2) {
          if (a) {
            var d2 = b2.deletions;
            null === d2 ? (b2.deletions = [c2], b2.flags |= 16) : d2.push(c2);
          }
        }
        function c(c2, d2) {
          if (!a) return null;
          for (; null !== d2; ) b(c2, d2), d2 = d2.sibling;
          return null;
        }
        function d(a2, b2) {
          for (a2 = /* @__PURE__ */ new Map(); null !== b2; ) null !== b2.key ? a2.set(b2.key, b2) : a2.set(b2.index, b2), b2 = b2.sibling;
          return a2;
        }
        function e(a2, b2) {
          a2 = Pg(a2, b2);
          a2.index = 0;
          a2.sibling = null;
          return a2;
        }
        function f(b2, c2, d2) {
          b2.index = d2;
          if (!a) return b2.flags |= 1048576, c2;
          d2 = b2.alternate;
          if (null !== d2) return d2 = d2.index, d2 < c2 ? (b2.flags |= 2, c2) : d2;
          b2.flags |= 2;
          return c2;
        }
        function g(b2) {
          a && null === b2.alternate && (b2.flags |= 2);
          return b2;
        }
        function h(a2, b2, c2, d2) {
          if (null === b2 || 6 !== b2.tag) return b2 = Qg(c2, a2.mode, d2), b2.return = a2, b2;
          b2 = e(b2, c2);
          b2.return = a2;
          return b2;
        }
        function k(a2, b2, c2, d2) {
          var f2 = c2.type;
          if (f2 === ya) return m(a2, b2, c2.props.children, d2, c2.key);
          if (null !== b2 && (b2.elementType === f2 || "object" === typeof f2 && null !== f2 && f2.$$typeof === Ha && Ng(f2) === b2.type)) return d2 = e(b2, c2.props), d2.ref = Lg(a2, b2, c2), d2.return = a2, d2;
          d2 = Rg(c2.type, c2.key, c2.props, null, a2.mode, d2);
          d2.ref = Lg(a2, b2, c2);
          d2.return = a2;
          return d2;
        }
        function l(a2, b2, c2, d2) {
          if (null === b2 || 4 !== b2.tag || b2.stateNode.containerInfo !== c2.containerInfo || b2.stateNode.implementation !== c2.implementation) return b2 = Sg(c2, a2.mode, d2), b2.return = a2, b2;
          b2 = e(b2, c2.children || []);
          b2.return = a2;
          return b2;
        }
        function m(a2, b2, c2, d2, f2) {
          if (null === b2 || 7 !== b2.tag) return b2 = Tg(c2, a2.mode, d2, f2), b2.return = a2, b2;
          b2 = e(b2, c2);
          b2.return = a2;
          return b2;
        }
        function q(a2, b2, c2) {
          if ("string" === typeof b2 && "" !== b2 || "number" === typeof b2) return b2 = Qg("" + b2, a2.mode, c2), b2.return = a2, b2;
          if ("object" === typeof b2 && null !== b2) {
            switch (b2.$$typeof) {
              case va:
                return c2 = Rg(b2.type, b2.key, b2.props, null, a2.mode, c2), c2.ref = Lg(a2, null, b2), c2.return = a2, c2;
              case wa:
                return b2 = Sg(b2, a2.mode, c2), b2.return = a2, b2;
              case Ha:
                var d2 = b2._init;
                return q(a2, d2(b2._payload), c2);
            }
            if (eb(b2) || Ka(b2)) return b2 = Tg(b2, a2.mode, c2, null), b2.return = a2, b2;
            Mg(a2, b2);
          }
          return null;
        }
        function r(a2, b2, c2, d2) {
          var e2 = null !== b2 ? b2.key : null;
          if ("string" === typeof c2 && "" !== c2 || "number" === typeof c2) return null !== e2 ? null : h(a2, b2, "" + c2, d2);
          if ("object" === typeof c2 && null !== c2) {
            switch (c2.$$typeof) {
              case va:
                return c2.key === e2 ? k(a2, b2, c2, d2) : null;
              case wa:
                return c2.key === e2 ? l(a2, b2, c2, d2) : null;
              case Ha:
                return e2 = c2._init, r(
                  a2,
                  b2,
                  e2(c2._payload),
                  d2
                );
            }
            if (eb(c2) || Ka(c2)) return null !== e2 ? null : m(a2, b2, c2, d2, null);
            Mg(a2, c2);
          }
          return null;
        }
        function y(a2, b2, c2, d2, e2) {
          if ("string" === typeof d2 && "" !== d2 || "number" === typeof d2) return a2 = a2.get(c2) || null, h(b2, a2, "" + d2, e2);
          if ("object" === typeof d2 && null !== d2) {
            switch (d2.$$typeof) {
              case va:
                return a2 = a2.get(null === d2.key ? c2 : d2.key) || null, k(b2, a2, d2, e2);
              case wa:
                return a2 = a2.get(null === d2.key ? c2 : d2.key) || null, l(b2, a2, d2, e2);
              case Ha:
                var f2 = d2._init;
                return y(a2, b2, c2, f2(d2._payload), e2);
            }
            if (eb(d2) || Ka(d2)) return a2 = a2.get(c2) || null, m(b2, a2, d2, e2, null);
            Mg(b2, d2);
          }
          return null;
        }
        function n(e2, g2, h2, k2) {
          for (var l2 = null, m2 = null, u = g2, w = g2 = 0, x = null; null !== u && w < h2.length; w++) {
            u.index > w ? (x = u, u = null) : x = u.sibling;
            var n2 = r(e2, u, h2[w], k2);
            if (null === n2) {
              null === u && (u = x);
              break;
            }
            a && u && null === n2.alternate && b(e2, u);
            g2 = f(n2, g2, w);
            null === m2 ? l2 = n2 : m2.sibling = n2;
            m2 = n2;
            u = x;
          }
          if (w === h2.length) return c(e2, u), I && tg(e2, w), l2;
          if (null === u) {
            for (; w < h2.length; w++) u = q(e2, h2[w], k2), null !== u && (g2 = f(u, g2, w), null === m2 ? l2 = u : m2.sibling = u, m2 = u);
            I && tg(e2, w);
            return l2;
          }
          for (u = d(e2, u); w < h2.length; w++) x = y(u, e2, w, h2[w], k2), null !== x && (a && null !== x.alternate && u.delete(null === x.key ? w : x.key), g2 = f(x, g2, w), null === m2 ? l2 = x : m2.sibling = x, m2 = x);
          a && u.forEach(function(a2) {
            return b(e2, a2);
          });
          I && tg(e2, w);
          return l2;
        }
        function t(e2, g2, h2, k2) {
          var l2 = Ka(h2);
          if ("function" !== typeof l2) throw Error(p(150));
          h2 = l2.call(h2);
          if (null == h2) throw Error(p(151));
          for (var u = l2 = null, m2 = g2, w = g2 = 0, x = null, n2 = h2.next(); null !== m2 && !n2.done; w++, n2 = h2.next()) {
            m2.index > w ? (x = m2, m2 = null) : x = m2.sibling;
            var t2 = r(e2, m2, n2.value, k2);
            if (null === t2) {
              null === m2 && (m2 = x);
              break;
            }
            a && m2 && null === t2.alternate && b(e2, m2);
            g2 = f(t2, g2, w);
            null === u ? l2 = t2 : u.sibling = t2;
            u = t2;
            m2 = x;
          }
          if (n2.done) return c(
            e2,
            m2
          ), I && tg(e2, w), l2;
          if (null === m2) {
            for (; !n2.done; w++, n2 = h2.next()) n2 = q(e2, n2.value, k2), null !== n2 && (g2 = f(n2, g2, w), null === u ? l2 = n2 : u.sibling = n2, u = n2);
            I && tg(e2, w);
            return l2;
          }
          for (m2 = d(e2, m2); !n2.done; w++, n2 = h2.next()) n2 = y(m2, e2, w, n2.value, k2), null !== n2 && (a && null !== n2.alternate && m2.delete(null === n2.key ? w : n2.key), g2 = f(n2, g2, w), null === u ? l2 = n2 : u.sibling = n2, u = n2);
          a && m2.forEach(function(a2) {
            return b(e2, a2);
          });
          I && tg(e2, w);
          return l2;
        }
        function J(a2, d2, f2, h2) {
          "object" === typeof f2 && null !== f2 && f2.type === ya && null === f2.key && (f2 = f2.props.children);
          if ("object" === typeof f2 && null !== f2) {
            switch (f2.$$typeof) {
              case va:
                a: {
                  for (var k2 = f2.key, l2 = d2; null !== l2; ) {
                    if (l2.key === k2) {
                      k2 = f2.type;
                      if (k2 === ya) {
                        if (7 === l2.tag) {
                          c(a2, l2.sibling);
                          d2 = e(l2, f2.props.children);
                          d2.return = a2;
                          a2 = d2;
                          break a;
                        }
                      } else if (l2.elementType === k2 || "object" === typeof k2 && null !== k2 && k2.$$typeof === Ha && Ng(k2) === l2.type) {
                        c(a2, l2.sibling);
                        d2 = e(l2, f2.props);
                        d2.ref = Lg(a2, l2, f2);
                        d2.return = a2;
                        a2 = d2;
                        break a;
                      }
                      c(a2, l2);
                      break;
                    } else b(a2, l2);
                    l2 = l2.sibling;
                  }
                  f2.type === ya ? (d2 = Tg(f2.props.children, a2.mode, h2, f2.key), d2.return = a2, a2 = d2) : (h2 = Rg(f2.type, f2.key, f2.props, null, a2.mode, h2), h2.ref = Lg(a2, d2, f2), h2.return = a2, a2 = h2);
                }
                return g(a2);
              case wa:
                a: {
                  for (l2 = f2.key; null !== d2; ) {
                    if (d2.key === l2) if (4 === d2.tag && d2.stateNode.containerInfo === f2.containerInfo && d2.stateNode.implementation === f2.implementation) {
                      c(a2, d2.sibling);
                      d2 = e(d2, f2.children || []);
                      d2.return = a2;
                      a2 = d2;
                      break a;
                    } else {
                      c(a2, d2);
                      break;
                    }
                    else b(a2, d2);
                    d2 = d2.sibling;
                  }
                  d2 = Sg(f2, a2.mode, h2);
                  d2.return = a2;
                  a2 = d2;
                }
                return g(a2);
              case Ha:
                return l2 = f2._init, J(a2, d2, l2(f2._payload), h2);
            }
            if (eb(f2)) return n(a2, d2, f2, h2);
            if (Ka(f2)) return t(a2, d2, f2, h2);
            Mg(a2, f2);
          }
          return "string" === typeof f2 && "" !== f2 || "number" === typeof f2 ? (f2 = "" + f2, null !== d2 && 6 === d2.tag ? (c(a2, d2.sibling), d2 = e(d2, f2), d2.return = a2, a2 = d2) : (c(a2, d2), d2 = Qg(f2, a2.mode, h2), d2.return = a2, a2 = d2), g(a2)) : c(a2, d2);
        }
        return J;
      }
      var Ug = Og(true);
      var Vg = Og(false);
      var Wg = Uf(null);
      var Xg = null;
      var Yg = null;
      var Zg = null;
      function $g() {
        Zg = Yg = Xg = null;
      }
      function ah(a) {
        var b = Wg.current;
        E(Wg);
        a._currentValue = b;
      }
      function bh(a, b, c) {
        for (; null !== a; ) {
          var d = a.alternate;
          (a.childLanes & b) !== b ? (a.childLanes |= b, null !== d && (d.childLanes |= b)) : null !== d && (d.childLanes & b) !== b && (d.childLanes |= b);
          if (a === c) break;
          a = a.return;
        }
      }
      function ch(a, b) {
        Xg = a;
        Zg = Yg = null;
        a = a.dependencies;
        null !== a && null !== a.firstContext && (0 !== (a.lanes & b) && (dh = true), a.firstContext = null);
      }
      function eh(a) {
        var b = a._currentValue;
        if (Zg !== a) if (a = { context: a, memoizedValue: b, next: null }, null === Yg) {
          if (null === Xg) throw Error(p(308));
          Yg = a;
          Xg.dependencies = { lanes: 0, firstContext: a };
        } else Yg = Yg.next = a;
        return b;
      }
      var fh = null;
      function gh(a) {
        null === fh ? fh = [a] : fh.push(a);
      }
      function hh(a, b, c, d) {
        var e = b.interleaved;
        null === e ? (c.next = c, gh(b)) : (c.next = e.next, e.next = c);
        b.interleaved = c;
        return ih(a, d);
      }
      function ih(a, b) {
        a.lanes |= b;
        var c = a.alternate;
        null !== c && (c.lanes |= b);
        c = a;
        for (a = a.return; null !== a; ) a.childLanes |= b, c = a.alternate, null !== c && (c.childLanes |= b), c = a, a = a.return;
        return 3 === c.tag ? c.stateNode : null;
      }
      var jh = false;
      function kh(a) {
        a.updateQueue = { baseState: a.memoizedState, firstBaseUpdate: null, lastBaseUpdate: null, shared: { pending: null, interleaved: null, lanes: 0 }, effects: null };
      }
      function lh(a, b) {
        a = a.updateQueue;
        b.updateQueue === a && (b.updateQueue = { baseState: a.baseState, firstBaseUpdate: a.firstBaseUpdate, lastBaseUpdate: a.lastBaseUpdate, shared: a.shared, effects: a.effects });
      }
      function mh(a, b) {
        return { eventTime: a, lane: b, tag: 0, payload: null, callback: null, next: null };
      }
      function nh(a, b, c) {
        var d = a.updateQueue;
        if (null === d) return null;
        d = d.shared;
        if (0 !== (K & 2)) {
          var e = d.pending;
          null === e ? b.next = b : (b.next = e.next, e.next = b);
          d.pending = b;
          return ih(a, c);
        }
        e = d.interleaved;
        null === e ? (b.next = b, gh(d)) : (b.next = e.next, e.next = b);
        d.interleaved = b;
        return ih(a, c);
      }
      function oh(a, b, c) {
        b = b.updateQueue;
        if (null !== b && (b = b.shared, 0 !== (c & 4194240))) {
          var d = b.lanes;
          d &= a.pendingLanes;
          c |= d;
          b.lanes = c;
          Cc(a, c);
        }
      }
      function ph(a, b) {
        var c = a.updateQueue, d = a.alternate;
        if (null !== d && (d = d.updateQueue, c === d)) {
          var e = null, f = null;
          c = c.firstBaseUpdate;
          if (null !== c) {
            do {
              var g = { eventTime: c.eventTime, lane: c.lane, tag: c.tag, payload: c.payload, callback: c.callback, next: null };
              null === f ? e = f = g : f = f.next = g;
              c = c.next;
            } while (null !== c);
            null === f ? e = f = b : f = f.next = b;
          } else e = f = b;
          c = { baseState: d.baseState, firstBaseUpdate: e, lastBaseUpdate: f, shared: d.shared, effects: d.effects };
          a.updateQueue = c;
          return;
        }
        a = c.lastBaseUpdate;
        null === a ? c.firstBaseUpdate = b : a.next = b;
        c.lastBaseUpdate = b;
      }
      function qh(a, b, c, d) {
        var e = a.updateQueue;
        jh = false;
        var f = e.firstBaseUpdate, g = e.lastBaseUpdate, h = e.shared.pending;
        if (null !== h) {
          e.shared.pending = null;
          var k = h, l = k.next;
          k.next = null;
          null === g ? f = l : g.next = l;
          g = k;
          var m = a.alternate;
          null !== m && (m = m.updateQueue, h = m.lastBaseUpdate, h !== g && (null === h ? m.firstBaseUpdate = l : h.next = l, m.lastBaseUpdate = k));
        }
        if (null !== f) {
          var q = e.baseState;
          g = 0;
          m = l = k = null;
          h = f;
          do {
            var r = h.lane, y = h.eventTime;
            if ((d & r) === r) {
              null !== m && (m = m.next = {
                eventTime: y,
                lane: 0,
                tag: h.tag,
                payload: h.payload,
                callback: h.callback,
                next: null
              });
              a: {
                var n = a, t = h;
                r = b;
                y = c;
                switch (t.tag) {
                  case 1:
                    n = t.payload;
                    if ("function" === typeof n) {
                      q = n.call(y, q, r);
                      break a;
                    }
                    q = n;
                    break a;
                  case 3:
                    n.flags = n.flags & -65537 | 128;
                  case 0:
                    n = t.payload;
                    r = "function" === typeof n ? n.call(y, q, r) : n;
                    if (null === r || void 0 === r) break a;
                    q = A({}, q, r);
                    break a;
                  case 2:
                    jh = true;
                }
              }
              null !== h.callback && 0 !== h.lane && (a.flags |= 64, r = e.effects, null === r ? e.effects = [h] : r.push(h));
            } else y = { eventTime: y, lane: r, tag: h.tag, payload: h.payload, callback: h.callback, next: null }, null === m ? (l = m = y, k = q) : m = m.next = y, g |= r;
            h = h.next;
            if (null === h) if (h = e.shared.pending, null === h) break;
            else r = h, h = r.next, r.next = null, e.lastBaseUpdate = r, e.shared.pending = null;
          } while (1);
          null === m && (k = q);
          e.baseState = k;
          e.firstBaseUpdate = l;
          e.lastBaseUpdate = m;
          b = e.shared.interleaved;
          if (null !== b) {
            e = b;
            do
              g |= e.lane, e = e.next;
            while (e !== b);
          } else null === f && (e.shared.lanes = 0);
          rh |= g;
          a.lanes = g;
          a.memoizedState = q;
        }
      }
      function sh(a, b, c) {
        a = b.effects;
        b.effects = null;
        if (null !== a) for (b = 0; b < a.length; b++) {
          var d = a[b], e = d.callback;
          if (null !== e) {
            d.callback = null;
            d = c;
            if ("function" !== typeof e) throw Error(p(191, e));
            e.call(d);
          }
        }
      }
      var th = {};
      var uh = Uf(th);
      var vh = Uf(th);
      var wh = Uf(th);
      function xh(a) {
        if (a === th) throw Error(p(174));
        return a;
      }
      function yh(a, b) {
        G(wh, b);
        G(vh, a);
        G(uh, th);
        a = b.nodeType;
        switch (a) {
          case 9:
          case 11:
            b = (b = b.documentElement) ? b.namespaceURI : lb(null, "");
            break;
          default:
            a = 8 === a ? b.parentNode : b, b = a.namespaceURI || null, a = a.tagName, b = lb(b, a);
        }
        E(uh);
        G(uh, b);
      }
      function zh() {
        E(uh);
        E(vh);
        E(wh);
      }
      function Ah(a) {
        xh(wh.current);
        var b = xh(uh.current);
        var c = lb(b, a.type);
        b !== c && (G(vh, a), G(uh, c));
      }
      function Bh(a) {
        vh.current === a && (E(uh), E(vh));
      }
      var L = Uf(0);
      function Ch(a) {
        for (var b = a; null !== b; ) {
          if (13 === b.tag) {
            var c = b.memoizedState;
            if (null !== c && (c = c.dehydrated, null === c || "$?" === c.data || "$!" === c.data)) return b;
          } else if (19 === b.tag && void 0 !== b.memoizedProps.revealOrder) {
            if (0 !== (b.flags & 128)) return b;
          } else if (null !== b.child) {
            b.child.return = b;
            b = b.child;
            continue;
          }
          if (b === a) break;
          for (; null === b.sibling; ) {
            if (null === b.return || b.return === a) return null;
            b = b.return;
          }
          b.sibling.return = b.return;
          b = b.sibling;
        }
        return null;
      }
      var Dh = [];
      function Eh() {
        for (var a = 0; a < Dh.length; a++) Dh[a]._workInProgressVersionPrimary = null;
        Dh.length = 0;
      }
      var Fh = ua.ReactCurrentDispatcher;
      var Gh = ua.ReactCurrentBatchConfig;
      var Hh = 0;
      var M = null;
      var N = null;
      var O = null;
      var Ih = false;
      var Jh = false;
      var Kh = 0;
      var Lh = 0;
      function P() {
        throw Error(p(321));
      }
      function Mh(a, b) {
        if (null === b) return false;
        for (var c = 0; c < b.length && c < a.length; c++) if (!He(a[c], b[c])) return false;
        return true;
      }
      function Nh(a, b, c, d, e, f) {
        Hh = f;
        M = b;
        b.memoizedState = null;
        b.updateQueue = null;
        b.lanes = 0;
        Fh.current = null === a || null === a.memoizedState ? Oh : Ph;
        a = c(d, e);
        if (Jh) {
          f = 0;
          do {
            Jh = false;
            Kh = 0;
            if (25 <= f) throw Error(p(301));
            f += 1;
            O = N = null;
            b.updateQueue = null;
            Fh.current = Qh;
            a = c(d, e);
          } while (Jh);
        }
        Fh.current = Rh;
        b = null !== N && null !== N.next;
        Hh = 0;
        O = N = M = null;
        Ih = false;
        if (b) throw Error(p(300));
        return a;
      }
      function Sh() {
        var a = 0 !== Kh;
        Kh = 0;
        return a;
      }
      function Th() {
        var a = { memoizedState: null, baseState: null, baseQueue: null, queue: null, next: null };
        null === O ? M.memoizedState = O = a : O = O.next = a;
        return O;
      }
      function Uh() {
        if (null === N) {
          var a = M.alternate;
          a = null !== a ? a.memoizedState : null;
        } else a = N.next;
        var b = null === O ? M.memoizedState : O.next;
        if (null !== b) O = b, N = a;
        else {
          if (null === a) throw Error(p(310));
          N = a;
          a = { memoizedState: N.memoizedState, baseState: N.baseState, baseQueue: N.baseQueue, queue: N.queue, next: null };
          null === O ? M.memoizedState = O = a : O = O.next = a;
        }
        return O;
      }
      function Vh(a, b) {
        return "function" === typeof b ? b(a) : b;
      }
      function Wh(a) {
        var b = Uh(), c = b.queue;
        if (null === c) throw Error(p(311));
        c.lastRenderedReducer = a;
        var d = N, e = d.baseQueue, f = c.pending;
        if (null !== f) {
          if (null !== e) {
            var g = e.next;
            e.next = f.next;
            f.next = g;
          }
          d.baseQueue = e = f;
          c.pending = null;
        }
        if (null !== e) {
          f = e.next;
          d = d.baseState;
          var h = g = null, k = null, l = f;
          do {
            var m = l.lane;
            if ((Hh & m) === m) null !== k && (k = k.next = { lane: 0, action: l.action, hasEagerState: l.hasEagerState, eagerState: l.eagerState, next: null }), d = l.hasEagerState ? l.eagerState : a(d, l.action);
            else {
              var q = {
                lane: m,
                action: l.action,
                hasEagerState: l.hasEagerState,
                eagerState: l.eagerState,
                next: null
              };
              null === k ? (h = k = q, g = d) : k = k.next = q;
              M.lanes |= m;
              rh |= m;
            }
            l = l.next;
          } while (null !== l && l !== f);
          null === k ? g = d : k.next = h;
          He(d, b.memoizedState) || (dh = true);
          b.memoizedState = d;
          b.baseState = g;
          b.baseQueue = k;
          c.lastRenderedState = d;
        }
        a = c.interleaved;
        if (null !== a) {
          e = a;
          do
            f = e.lane, M.lanes |= f, rh |= f, e = e.next;
          while (e !== a);
        } else null === e && (c.lanes = 0);
        return [b.memoizedState, c.dispatch];
      }
      function Xh(a) {
        var b = Uh(), c = b.queue;
        if (null === c) throw Error(p(311));
        c.lastRenderedReducer = a;
        var d = c.dispatch, e = c.pending, f = b.memoizedState;
        if (null !== e) {
          c.pending = null;
          var g = e = e.next;
          do
            f = a(f, g.action), g = g.next;
          while (g !== e);
          He(f, b.memoizedState) || (dh = true);
          b.memoizedState = f;
          null === b.baseQueue && (b.baseState = f);
          c.lastRenderedState = f;
        }
        return [f, d];
      }
      function Yh() {
      }
      function Zh(a, b) {
        var c = M, d = Uh(), e = b(), f = !He(d.memoizedState, e);
        f && (d.memoizedState = e, dh = true);
        d = d.queue;
        $h(ai.bind(null, c, d, a), [a]);
        if (d.getSnapshot !== b || f || null !== O && O.memoizedState.tag & 1) {
          c.flags |= 2048;
          bi(9, ci.bind(null, c, d, e, b), void 0, null);
          if (null === Q) throw Error(p(349));
          0 !== (Hh & 30) || di(c, b, e);
        }
        return e;
      }
      function di(a, b, c) {
        a.flags |= 16384;
        a = { getSnapshot: b, value: c };
        b = M.updateQueue;
        null === b ? (b = { lastEffect: null, stores: null }, M.updateQueue = b, b.stores = [a]) : (c = b.stores, null === c ? b.stores = [a] : c.push(a));
      }
      function ci(a, b, c, d) {
        b.value = c;
        b.getSnapshot = d;
        ei(b) && fi(a);
      }
      function ai(a, b, c) {
        return c(function() {
          ei(b) && fi(a);
        });
      }
      function ei(a) {
        var b = a.getSnapshot;
        a = a.value;
        try {
          var c = b();
          return !He(a, c);
        } catch (d) {
          return true;
        }
      }
      function fi(a) {
        var b = ih(a, 1);
        null !== b && gi(b, a, 1, -1);
      }
      function hi(a) {
        var b = Th();
        "function" === typeof a && (a = a());
        b.memoizedState = b.baseState = a;
        a = { pending: null, interleaved: null, lanes: 0, dispatch: null, lastRenderedReducer: Vh, lastRenderedState: a };
        b.queue = a;
        a = a.dispatch = ii.bind(null, M, a);
        return [b.memoizedState, a];
      }
      function bi(a, b, c, d) {
        a = { tag: a, create: b, destroy: c, deps: d, next: null };
        b = M.updateQueue;
        null === b ? (b = { lastEffect: null, stores: null }, M.updateQueue = b, b.lastEffect = a.next = a) : (c = b.lastEffect, null === c ? b.lastEffect = a.next = a : (d = c.next, c.next = a, a.next = d, b.lastEffect = a));
        return a;
      }
      function ji() {
        return Uh().memoizedState;
      }
      function ki(a, b, c, d) {
        var e = Th();
        M.flags |= a;
        e.memoizedState = bi(1 | b, c, void 0, void 0 === d ? null : d);
      }
      function li(a, b, c, d) {
        var e = Uh();
        d = void 0 === d ? null : d;
        var f = void 0;
        if (null !== N) {
          var g = N.memoizedState;
          f = g.destroy;
          if (null !== d && Mh(d, g.deps)) {
            e.memoizedState = bi(b, c, f, d);
            return;
          }
        }
        M.flags |= a;
        e.memoizedState = bi(1 | b, c, f, d);
      }
      function mi(a, b) {
        return ki(8390656, 8, a, b);
      }
      function $h(a, b) {
        return li(2048, 8, a, b);
      }
      function ni(a, b) {
        return li(4, 2, a, b);
      }
      function oi(a, b) {
        return li(4, 4, a, b);
      }
      function pi(a, b) {
        if ("function" === typeof b) return a = a(), b(a), function() {
          b(null);
        };
        if (null !== b && void 0 !== b) return a = a(), b.current = a, function() {
          b.current = null;
        };
      }
      function qi(a, b, c) {
        c = null !== c && void 0 !== c ? c.concat([a]) : null;
        return li(4, 4, pi.bind(null, b, a), c);
      }
      function ri() {
      }
      function si(a, b) {
        var c = Uh();
        b = void 0 === b ? null : b;
        var d = c.memoizedState;
        if (null !== d && null !== b && Mh(b, d[1])) return d[0];
        c.memoizedState = [a, b];
        return a;
      }
      function ti(a, b) {
        var c = Uh();
        b = void 0 === b ? null : b;
        var d = c.memoizedState;
        if (null !== d && null !== b && Mh(b, d[1])) return d[0];
        a = a();
        c.memoizedState = [a, b];
        return a;
      }
      function ui(a, b, c) {
        if (0 === (Hh & 21)) return a.baseState && (a.baseState = false, dh = true), a.memoizedState = c;
        He(c, b) || (c = yc(), M.lanes |= c, rh |= c, a.baseState = true);
        return b;
      }
      function vi(a, b) {
        var c = C;
        C = 0 !== c && 4 > c ? c : 4;
        a(true);
        var d = Gh.transition;
        Gh.transition = {};
        try {
          a(false), b();
        } finally {
          C = c, Gh.transition = d;
        }
      }
      function wi() {
        return Uh().memoizedState;
      }
      function xi(a, b, c) {
        var d = yi(a);
        c = { lane: d, action: c, hasEagerState: false, eagerState: null, next: null };
        if (zi(a)) Ai(b, c);
        else if (c = hh(a, b, c, d), null !== c) {
          var e = R();
          gi(c, a, d, e);
          Bi(c, b, d);
        }
      }
      function ii(a, b, c) {
        var d = yi(a), e = { lane: d, action: c, hasEagerState: false, eagerState: null, next: null };
        if (zi(a)) Ai(b, e);
        else {
          var f = a.alternate;
          if (0 === a.lanes && (null === f || 0 === f.lanes) && (f = b.lastRenderedReducer, null !== f)) try {
            var g = b.lastRenderedState, h = f(g, c);
            e.hasEagerState = true;
            e.eagerState = h;
            if (He(h, g)) {
              var k = b.interleaved;
              null === k ? (e.next = e, gh(b)) : (e.next = k.next, k.next = e);
              b.interleaved = e;
              return;
            }
          } catch (l) {
          } finally {
          }
          c = hh(a, b, e, d);
          null !== c && (e = R(), gi(c, a, d, e), Bi(c, b, d));
        }
      }
      function zi(a) {
        var b = a.alternate;
        return a === M || null !== b && b === M;
      }
      function Ai(a, b) {
        Jh = Ih = true;
        var c = a.pending;
        null === c ? b.next = b : (b.next = c.next, c.next = b);
        a.pending = b;
      }
      function Bi(a, b, c) {
        if (0 !== (c & 4194240)) {
          var d = b.lanes;
          d &= a.pendingLanes;
          c |= d;
          b.lanes = c;
          Cc(a, c);
        }
      }
      var Rh = { readContext: eh, useCallback: P, useContext: P, useEffect: P, useImperativeHandle: P, useInsertionEffect: P, useLayoutEffect: P, useMemo: P, useReducer: P, useRef: P, useState: P, useDebugValue: P, useDeferredValue: P, useTransition: P, useMutableSource: P, useSyncExternalStore: P, useId: P, unstable_isNewReconciler: false };
      var Oh = { readContext: eh, useCallback: function(a, b) {
        Th().memoizedState = [a, void 0 === b ? null : b];
        return a;
      }, useContext: eh, useEffect: mi, useImperativeHandle: function(a, b, c) {
        c = null !== c && void 0 !== c ? c.concat([a]) : null;
        return ki(
          4194308,
          4,
          pi.bind(null, b, a),
          c
        );
      }, useLayoutEffect: function(a, b) {
        return ki(4194308, 4, a, b);
      }, useInsertionEffect: function(a, b) {
        return ki(4, 2, a, b);
      }, useMemo: function(a, b) {
        var c = Th();
        b = void 0 === b ? null : b;
        a = a();
        c.memoizedState = [a, b];
        return a;
      }, useReducer: function(a, b, c) {
        var d = Th();
        b = void 0 !== c ? c(b) : b;
        d.memoizedState = d.baseState = b;
        a = { pending: null, interleaved: null, lanes: 0, dispatch: null, lastRenderedReducer: a, lastRenderedState: b };
        d.queue = a;
        a = a.dispatch = xi.bind(null, M, a);
        return [d.memoizedState, a];
      }, useRef: function(a) {
        var b = Th();
        a = { current: a };
        return b.memoizedState = a;
      }, useState: hi, useDebugValue: ri, useDeferredValue: function(a) {
        return Th().memoizedState = a;
      }, useTransition: function() {
        var a = hi(false), b = a[0];
        a = vi.bind(null, a[1]);
        Th().memoizedState = a;
        return [b, a];
      }, useMutableSource: function() {
      }, useSyncExternalStore: function(a, b, c) {
        var d = M, e = Th();
        if (I) {
          if (void 0 === c) throw Error(p(407));
          c = c();
        } else {
          c = b();
          if (null === Q) throw Error(p(349));
          0 !== (Hh & 30) || di(d, b, c);
        }
        e.memoizedState = c;
        var f = { value: c, getSnapshot: b };
        e.queue = f;
        mi(ai.bind(
          null,
          d,
          f,
          a
        ), [a]);
        d.flags |= 2048;
        bi(9, ci.bind(null, d, f, c, b), void 0, null);
        return c;
      }, useId: function() {
        var a = Th(), b = Q.identifierPrefix;
        if (I) {
          var c = sg;
          var d = rg;
          c = (d & ~(1 << 32 - oc(d) - 1)).toString(32) + c;
          b = ":" + b + "R" + c;
          c = Kh++;
          0 < c && (b += "H" + c.toString(32));
          b += ":";
        } else c = Lh++, b = ":" + b + "r" + c.toString(32) + ":";
        return a.memoizedState = b;
      }, unstable_isNewReconciler: false };
      var Ph = {
        readContext: eh,
        useCallback: si,
        useContext: eh,
        useEffect: $h,
        useImperativeHandle: qi,
        useInsertionEffect: ni,
        useLayoutEffect: oi,
        useMemo: ti,
        useReducer: Wh,
        useRef: ji,
        useState: function() {
          return Wh(Vh);
        },
        useDebugValue: ri,
        useDeferredValue: function(a) {
          var b = Uh();
          return ui(b, N.memoizedState, a);
        },
        useTransition: function() {
          var a = Wh(Vh)[0], b = Uh().memoizedState;
          return [a, b];
        },
        useMutableSource: Yh,
        useSyncExternalStore: Zh,
        useId: wi,
        unstable_isNewReconciler: false
      };
      var Qh = { readContext: eh, useCallback: si, useContext: eh, useEffect: $h, useImperativeHandle: qi, useInsertionEffect: ni, useLayoutEffect: oi, useMemo: ti, useReducer: Xh, useRef: ji, useState: function() {
        return Xh(Vh);
      }, useDebugValue: ri, useDeferredValue: function(a) {
        var b = Uh();
        return null === N ? b.memoizedState = a : ui(b, N.memoizedState, a);
      }, useTransition: function() {
        var a = Xh(Vh)[0], b = Uh().memoizedState;
        return [a, b];
      }, useMutableSource: Yh, useSyncExternalStore: Zh, useId: wi, unstable_isNewReconciler: false };
      function Ci(a, b) {
        if (a && a.defaultProps) {
          b = A({}, b);
          a = a.defaultProps;
          for (var c in a) void 0 === b[c] && (b[c] = a[c]);
          return b;
        }
        return b;
      }
      function Di(a, b, c, d) {
        b = a.memoizedState;
        c = c(d, b);
        c = null === c || void 0 === c ? b : A({}, b, c);
        a.memoizedState = c;
        0 === a.lanes && (a.updateQueue.baseState = c);
      }
      var Ei = { isMounted: function(a) {
        return (a = a._reactInternals) ? Vb(a) === a : false;
      }, enqueueSetState: function(a, b, c) {
        a = a._reactInternals;
        var d = R(), e = yi(a), f = mh(d, e);
        f.payload = b;
        void 0 !== c && null !== c && (f.callback = c);
        b = nh(a, f, e);
        null !== b && (gi(b, a, e, d), oh(b, a, e));
      }, enqueueReplaceState: function(a, b, c) {
        a = a._reactInternals;
        var d = R(), e = yi(a), f = mh(d, e);
        f.tag = 1;
        f.payload = b;
        void 0 !== c && null !== c && (f.callback = c);
        b = nh(a, f, e);
        null !== b && (gi(b, a, e, d), oh(b, a, e));
      }, enqueueForceUpdate: function(a, b) {
        a = a._reactInternals;
        var c = R(), d = yi(a), e = mh(c, d);
        e.tag = 2;
        void 0 !== b && null !== b && (e.callback = b);
        b = nh(a, e, d);
        null !== b && (gi(b, a, d, c), oh(b, a, d));
      } };
      function Fi(a, b, c, d, e, f, g) {
        a = a.stateNode;
        return "function" === typeof a.shouldComponentUpdate ? a.shouldComponentUpdate(d, f, g) : b.prototype && b.prototype.isPureReactComponent ? !Ie(c, d) || !Ie(e, f) : true;
      }
      function Gi(a, b, c) {
        var d = false, e = Vf;
        var f = b.contextType;
        "object" === typeof f && null !== f ? f = eh(f) : (e = Zf(b) ? Xf : H.current, d = b.contextTypes, f = (d = null !== d && void 0 !== d) ? Yf(a, e) : Vf);
        b = new b(c, f);
        a.memoizedState = null !== b.state && void 0 !== b.state ? b.state : null;
        b.updater = Ei;
        a.stateNode = b;
        b._reactInternals = a;
        d && (a = a.stateNode, a.__reactInternalMemoizedUnmaskedChildContext = e, a.__reactInternalMemoizedMaskedChildContext = f);
        return b;
      }
      function Hi(a, b, c, d) {
        a = b.state;
        "function" === typeof b.componentWillReceiveProps && b.componentWillReceiveProps(c, d);
        "function" === typeof b.UNSAFE_componentWillReceiveProps && b.UNSAFE_componentWillReceiveProps(c, d);
        b.state !== a && Ei.enqueueReplaceState(b, b.state, null);
      }
      function Ii(a, b, c, d) {
        var e = a.stateNode;
        e.props = c;
        e.state = a.memoizedState;
        e.refs = {};
        kh(a);
        var f = b.contextType;
        "object" === typeof f && null !== f ? e.context = eh(f) : (f = Zf(b) ? Xf : H.current, e.context = Yf(a, f));
        e.state = a.memoizedState;
        f = b.getDerivedStateFromProps;
        "function" === typeof f && (Di(a, b, f, c), e.state = a.memoizedState);
        "function" === typeof b.getDerivedStateFromProps || "function" === typeof e.getSnapshotBeforeUpdate || "function" !== typeof e.UNSAFE_componentWillMount && "function" !== typeof e.componentWillMount || (b = e.state, "function" === typeof e.componentWillMount && e.componentWillMount(), "function" === typeof e.UNSAFE_componentWillMount && e.UNSAFE_componentWillMount(), b !== e.state && Ei.enqueueReplaceState(e, e.state, null), qh(a, c, e, d), e.state = a.memoizedState);
        "function" === typeof e.componentDidMount && (a.flags |= 4194308);
      }
      function Ji(a, b) {
        try {
          var c = "", d = b;
          do
            c += Pa(d), d = d.return;
          while (d);
          var e = c;
        } catch (f) {
          e = "\nError generating stack: " + f.message + "\n" + f.stack;
        }
        return { value: a, source: b, stack: e, digest: null };
      }
      function Ki(a, b, c) {
        return { value: a, source: null, stack: null != c ? c : null, digest: null != b ? b : null };
      }
      function Li(a, b) {
        try {
          console.error(b.value);
        } catch (c) {
          setTimeout(function() {
            throw c;
          });
        }
      }
      var Mi = "function" === typeof WeakMap ? WeakMap : Map;
      function Ni(a, b, c) {
        c = mh(-1, c);
        c.tag = 3;
        c.payload = { element: null };
        var d = b.value;
        c.callback = function() {
          Oi || (Oi = true, Pi = d);
          Li(a, b);
        };
        return c;
      }
      function Qi(a, b, c) {
        c = mh(-1, c);
        c.tag = 3;
        var d = a.type.getDerivedStateFromError;
        if ("function" === typeof d) {
          var e = b.value;
          c.payload = function() {
            return d(e);
          };
          c.callback = function() {
            Li(a, b);
          };
        }
        var f = a.stateNode;
        null !== f && "function" === typeof f.componentDidCatch && (c.callback = function() {
          Li(a, b);
          "function" !== typeof d && (null === Ri ? Ri = /* @__PURE__ */ new Set([this]) : Ri.add(this));
          var c2 = b.stack;
          this.componentDidCatch(b.value, { componentStack: null !== c2 ? c2 : "" });
        });
        return c;
      }
      function Si(a, b, c) {
        var d = a.pingCache;
        if (null === d) {
          d = a.pingCache = new Mi();
          var e = /* @__PURE__ */ new Set();
          d.set(b, e);
        } else e = d.get(b), void 0 === e && (e = /* @__PURE__ */ new Set(), d.set(b, e));
        e.has(c) || (e.add(c), a = Ti.bind(null, a, b, c), b.then(a, a));
      }
      function Ui(a) {
        do {
          var b;
          if (b = 13 === a.tag) b = a.memoizedState, b = null !== b ? null !== b.dehydrated ? true : false : true;
          if (b) return a;
          a = a.return;
        } while (null !== a);
        return null;
      }
      function Vi(a, b, c, d, e) {
        if (0 === (a.mode & 1)) return a === b ? a.flags |= 65536 : (a.flags |= 128, c.flags |= 131072, c.flags &= -52805, 1 === c.tag && (null === c.alternate ? c.tag = 17 : (b = mh(-1, 1), b.tag = 2, nh(c, b, 1))), c.lanes |= 1), a;
        a.flags |= 65536;
        a.lanes = e;
        return a;
      }
      var Wi = ua.ReactCurrentOwner;
      var dh = false;
      function Xi(a, b, c, d) {
        b.child = null === a ? Vg(b, null, c, d) : Ug(b, a.child, c, d);
      }
      function Yi(a, b, c, d, e) {
        c = c.render;
        var f = b.ref;
        ch(b, e);
        d = Nh(a, b, c, d, f, e);
        c = Sh();
        if (null !== a && !dh) return b.updateQueue = a.updateQueue, b.flags &= -2053, a.lanes &= ~e, Zi(a, b, e);
        I && c && vg(b);
        b.flags |= 1;
        Xi(a, b, d, e);
        return b.child;
      }
      function $i(a, b, c, d, e) {
        if (null === a) {
          var f = c.type;
          if ("function" === typeof f && !aj(f) && void 0 === f.defaultProps && null === c.compare && void 0 === c.defaultProps) return b.tag = 15, b.type = f, bj(a, b, f, d, e);
          a = Rg(c.type, null, d, b, b.mode, e);
          a.ref = b.ref;
          a.return = b;
          return b.child = a;
        }
        f = a.child;
        if (0 === (a.lanes & e)) {
          var g = f.memoizedProps;
          c = c.compare;
          c = null !== c ? c : Ie;
          if (c(g, d) && a.ref === b.ref) return Zi(a, b, e);
        }
        b.flags |= 1;
        a = Pg(f, d);
        a.ref = b.ref;
        a.return = b;
        return b.child = a;
      }
      function bj(a, b, c, d, e) {
        if (null !== a) {
          var f = a.memoizedProps;
          if (Ie(f, d) && a.ref === b.ref) if (dh = false, b.pendingProps = d = f, 0 !== (a.lanes & e)) 0 !== (a.flags & 131072) && (dh = true);
          else return b.lanes = a.lanes, Zi(a, b, e);
        }
        return cj(a, b, c, d, e);
      }
      function dj(a, b, c) {
        var d = b.pendingProps, e = d.children, f = null !== a ? a.memoizedState : null;
        if ("hidden" === d.mode) if (0 === (b.mode & 1)) b.memoizedState = { baseLanes: 0, cachePool: null, transitions: null }, G(ej, fj), fj |= c;
        else {
          if (0 === (c & 1073741824)) return a = null !== f ? f.baseLanes | c : c, b.lanes = b.childLanes = 1073741824, b.memoizedState = { baseLanes: a, cachePool: null, transitions: null }, b.updateQueue = null, G(ej, fj), fj |= a, null;
          b.memoizedState = { baseLanes: 0, cachePool: null, transitions: null };
          d = null !== f ? f.baseLanes : c;
          G(ej, fj);
          fj |= d;
        }
        else null !== f ? (d = f.baseLanes | c, b.memoizedState = null) : d = c, G(ej, fj), fj |= d;
        Xi(a, b, e, c);
        return b.child;
      }
      function gj(a, b) {
        var c = b.ref;
        if (null === a && null !== c || null !== a && a.ref !== c) b.flags |= 512, b.flags |= 2097152;
      }
      function cj(a, b, c, d, e) {
        var f = Zf(c) ? Xf : H.current;
        f = Yf(b, f);
        ch(b, e);
        c = Nh(a, b, c, d, f, e);
        d = Sh();
        if (null !== a && !dh) return b.updateQueue = a.updateQueue, b.flags &= -2053, a.lanes &= ~e, Zi(a, b, e);
        I && d && vg(b);
        b.flags |= 1;
        Xi(a, b, c, e);
        return b.child;
      }
      function hj(a, b, c, d, e) {
        if (Zf(c)) {
          var f = true;
          cg(b);
        } else f = false;
        ch(b, e);
        if (null === b.stateNode) ij(a, b), Gi(b, c, d), Ii(b, c, d, e), d = true;
        else if (null === a) {
          var g = b.stateNode, h = b.memoizedProps;
          g.props = h;
          var k = g.context, l = c.contextType;
          "object" === typeof l && null !== l ? l = eh(l) : (l = Zf(c) ? Xf : H.current, l = Yf(b, l));
          var m = c.getDerivedStateFromProps, q = "function" === typeof m || "function" === typeof g.getSnapshotBeforeUpdate;
          q || "function" !== typeof g.UNSAFE_componentWillReceiveProps && "function" !== typeof g.componentWillReceiveProps || (h !== d || k !== l) && Hi(b, g, d, l);
          jh = false;
          var r = b.memoizedState;
          g.state = r;
          qh(b, d, g, e);
          k = b.memoizedState;
          h !== d || r !== k || Wf.current || jh ? ("function" === typeof m && (Di(b, c, m, d), k = b.memoizedState), (h = jh || Fi(b, c, h, d, r, k, l)) ? (q || "function" !== typeof g.UNSAFE_componentWillMount && "function" !== typeof g.componentWillMount || ("function" === typeof g.componentWillMount && g.componentWillMount(), "function" === typeof g.UNSAFE_componentWillMount && g.UNSAFE_componentWillMount()), "function" === typeof g.componentDidMount && (b.flags |= 4194308)) : ("function" === typeof g.componentDidMount && (b.flags |= 4194308), b.memoizedProps = d, b.memoizedState = k), g.props = d, g.state = k, g.context = l, d = h) : ("function" === typeof g.componentDidMount && (b.flags |= 4194308), d = false);
        } else {
          g = b.stateNode;
          lh(a, b);
          h = b.memoizedProps;
          l = b.type === b.elementType ? h : Ci(b.type, h);
          g.props = l;
          q = b.pendingProps;
          r = g.context;
          k = c.contextType;
          "object" === typeof k && null !== k ? k = eh(k) : (k = Zf(c) ? Xf : H.current, k = Yf(b, k));
          var y = c.getDerivedStateFromProps;
          (m = "function" === typeof y || "function" === typeof g.getSnapshotBeforeUpdate) || "function" !== typeof g.UNSAFE_componentWillReceiveProps && "function" !== typeof g.componentWillReceiveProps || (h !== q || r !== k) && Hi(b, g, d, k);
          jh = false;
          r = b.memoizedState;
          g.state = r;
          qh(b, d, g, e);
          var n = b.memoizedState;
          h !== q || r !== n || Wf.current || jh ? ("function" === typeof y && (Di(b, c, y, d), n = b.memoizedState), (l = jh || Fi(b, c, l, d, r, n, k) || false) ? (m || "function" !== typeof g.UNSAFE_componentWillUpdate && "function" !== typeof g.componentWillUpdate || ("function" === typeof g.componentWillUpdate && g.componentWillUpdate(d, n, k), "function" === typeof g.UNSAFE_componentWillUpdate && g.UNSAFE_componentWillUpdate(d, n, k)), "function" === typeof g.componentDidUpdate && (b.flags |= 4), "function" === typeof g.getSnapshotBeforeUpdate && (b.flags |= 1024)) : ("function" !== typeof g.componentDidUpdate || h === a.memoizedProps && r === a.memoizedState || (b.flags |= 4), "function" !== typeof g.getSnapshotBeforeUpdate || h === a.memoizedProps && r === a.memoizedState || (b.flags |= 1024), b.memoizedProps = d, b.memoizedState = n), g.props = d, g.state = n, g.context = k, d = l) : ("function" !== typeof g.componentDidUpdate || h === a.memoizedProps && r === a.memoizedState || (b.flags |= 4), "function" !== typeof g.getSnapshotBeforeUpdate || h === a.memoizedProps && r === a.memoizedState || (b.flags |= 1024), d = false);
        }
        return jj(a, b, c, d, f, e);
      }
      function jj(a, b, c, d, e, f) {
        gj(a, b);
        var g = 0 !== (b.flags & 128);
        if (!d && !g) return e && dg(b, c, false), Zi(a, b, f);
        d = b.stateNode;
        Wi.current = b;
        var h = g && "function" !== typeof c.getDerivedStateFromError ? null : d.render();
        b.flags |= 1;
        null !== a && g ? (b.child = Ug(b, a.child, null, f), b.child = Ug(b, null, h, f)) : Xi(a, b, h, f);
        b.memoizedState = d.state;
        e && dg(b, c, true);
        return b.child;
      }
      function kj(a) {
        var b = a.stateNode;
        b.pendingContext ? ag(a, b.pendingContext, b.pendingContext !== b.context) : b.context && ag(a, b.context, false);
        yh(a, b.containerInfo);
      }
      function lj(a, b, c, d, e) {
        Ig();
        Jg(e);
        b.flags |= 256;
        Xi(a, b, c, d);
        return b.child;
      }
      var mj = { dehydrated: null, treeContext: null, retryLane: 0 };
      function nj(a) {
        return { baseLanes: a, cachePool: null, transitions: null };
      }
      function oj(a, b, c) {
        var d = b.pendingProps, e = L.current, f = false, g = 0 !== (b.flags & 128), h;
        (h = g) || (h = null !== a && null === a.memoizedState ? false : 0 !== (e & 2));
        if (h) f = true, b.flags &= -129;
        else if (null === a || null !== a.memoizedState) e |= 1;
        G(L, e & 1);
        if (null === a) {
          Eg(b);
          a = b.memoizedState;
          if (null !== a && (a = a.dehydrated, null !== a)) return 0 === (b.mode & 1) ? b.lanes = 1 : "$!" === a.data ? b.lanes = 8 : b.lanes = 1073741824, null;
          g = d.children;
          a = d.fallback;
          return f ? (d = b.mode, f = b.child, g = { mode: "hidden", children: g }, 0 === (d & 1) && null !== f ? (f.childLanes = 0, f.pendingProps = g) : f = pj(g, d, 0, null), a = Tg(a, d, c, null), f.return = b, a.return = b, f.sibling = a, b.child = f, b.child.memoizedState = nj(c), b.memoizedState = mj, a) : qj(b, g);
        }
        e = a.memoizedState;
        if (null !== e && (h = e.dehydrated, null !== h)) return rj(a, b, g, d, h, e, c);
        if (f) {
          f = d.fallback;
          g = b.mode;
          e = a.child;
          h = e.sibling;
          var k = { mode: "hidden", children: d.children };
          0 === (g & 1) && b.child !== e ? (d = b.child, d.childLanes = 0, d.pendingProps = k, b.deletions = null) : (d = Pg(e, k), d.subtreeFlags = e.subtreeFlags & 14680064);
          null !== h ? f = Pg(h, f) : (f = Tg(f, g, c, null), f.flags |= 2);
          f.return = b;
          d.return = b;
          d.sibling = f;
          b.child = d;
          d = f;
          f = b.child;
          g = a.child.memoizedState;
          g = null === g ? nj(c) : { baseLanes: g.baseLanes | c, cachePool: null, transitions: g.transitions };
          f.memoizedState = g;
          f.childLanes = a.childLanes & ~c;
          b.memoizedState = mj;
          return d;
        }
        f = a.child;
        a = f.sibling;
        d = Pg(f, { mode: "visible", children: d.children });
        0 === (b.mode & 1) && (d.lanes = c);
        d.return = b;
        d.sibling = null;
        null !== a && (c = b.deletions, null === c ? (b.deletions = [a], b.flags |= 16) : c.push(a));
        b.child = d;
        b.memoizedState = null;
        return d;
      }
      function qj(a, b) {
        b = pj({ mode: "visible", children: b }, a.mode, 0, null);
        b.return = a;
        return a.child = b;
      }
      function sj(a, b, c, d) {
        null !== d && Jg(d);
        Ug(b, a.child, null, c);
        a = qj(b, b.pendingProps.children);
        a.flags |= 2;
        b.memoizedState = null;
        return a;
      }
      function rj(a, b, c, d, e, f, g) {
        if (c) {
          if (b.flags & 256) return b.flags &= -257, d = Ki(Error(p(422))), sj(a, b, g, d);
          if (null !== b.memoizedState) return b.child = a.child, b.flags |= 128, null;
          f = d.fallback;
          e = b.mode;
          d = pj({ mode: "visible", children: d.children }, e, 0, null);
          f = Tg(f, e, g, null);
          f.flags |= 2;
          d.return = b;
          f.return = b;
          d.sibling = f;
          b.child = d;
          0 !== (b.mode & 1) && Ug(b, a.child, null, g);
          b.child.memoizedState = nj(g);
          b.memoizedState = mj;
          return f;
        }
        if (0 === (b.mode & 1)) return sj(a, b, g, null);
        if ("$!" === e.data) {
          d = e.nextSibling && e.nextSibling.dataset;
          if (d) var h = d.dgst;
          d = h;
          f = Error(p(419));
          d = Ki(f, d, void 0);
          return sj(a, b, g, d);
        }
        h = 0 !== (g & a.childLanes);
        if (dh || h) {
          d = Q;
          if (null !== d) {
            switch (g & -g) {
              case 4:
                e = 2;
                break;
              case 16:
                e = 8;
                break;
              case 64:
              case 128:
              case 256:
              case 512:
              case 1024:
              case 2048:
              case 4096:
              case 8192:
              case 16384:
              case 32768:
              case 65536:
              case 131072:
              case 262144:
              case 524288:
              case 1048576:
              case 2097152:
              case 4194304:
              case 8388608:
              case 16777216:
              case 33554432:
              case 67108864:
                e = 32;
                break;
              case 536870912:
                e = 268435456;
                break;
              default:
                e = 0;
            }
            e = 0 !== (e & (d.suspendedLanes | g)) ? 0 : e;
            0 !== e && e !== f.retryLane && (f.retryLane = e, ih(a, e), gi(d, a, e, -1));
          }
          tj();
          d = Ki(Error(p(421)));
          return sj(a, b, g, d);
        }
        if ("$?" === e.data) return b.flags |= 128, b.child = a.child, b = uj.bind(null, a), e._reactRetry = b, null;
        a = f.treeContext;
        yg = Lf(e.nextSibling);
        xg = b;
        I = true;
        zg = null;
        null !== a && (og[pg++] = rg, og[pg++] = sg, og[pg++] = qg, rg = a.id, sg = a.overflow, qg = b);
        b = qj(b, d.children);
        b.flags |= 4096;
        return b;
      }
      function vj(a, b, c) {
        a.lanes |= b;
        var d = a.alternate;
        null !== d && (d.lanes |= b);
        bh(a.return, b, c);
      }
      function wj(a, b, c, d, e) {
        var f = a.memoizedState;
        null === f ? a.memoizedState = { isBackwards: b, rendering: null, renderingStartTime: 0, last: d, tail: c, tailMode: e } : (f.isBackwards = b, f.rendering = null, f.renderingStartTime = 0, f.last = d, f.tail = c, f.tailMode = e);
      }
      function xj(a, b, c) {
        var d = b.pendingProps, e = d.revealOrder, f = d.tail;
        Xi(a, b, d.children, c);
        d = L.current;
        if (0 !== (d & 2)) d = d & 1 | 2, b.flags |= 128;
        else {
          if (null !== a && 0 !== (a.flags & 128)) a: for (a = b.child; null !== a; ) {
            if (13 === a.tag) null !== a.memoizedState && vj(a, c, b);
            else if (19 === a.tag) vj(a, c, b);
            else if (null !== a.child) {
              a.child.return = a;
              a = a.child;
              continue;
            }
            if (a === b) break a;
            for (; null === a.sibling; ) {
              if (null === a.return || a.return === b) break a;
              a = a.return;
            }
            a.sibling.return = a.return;
            a = a.sibling;
          }
          d &= 1;
        }
        G(L, d);
        if (0 === (b.mode & 1)) b.memoizedState = null;
        else switch (e) {
          case "forwards":
            c = b.child;
            for (e = null; null !== c; ) a = c.alternate, null !== a && null === Ch(a) && (e = c), c = c.sibling;
            c = e;
            null === c ? (e = b.child, b.child = null) : (e = c.sibling, c.sibling = null);
            wj(b, false, e, c, f);
            break;
          case "backwards":
            c = null;
            e = b.child;
            for (b.child = null; null !== e; ) {
              a = e.alternate;
              if (null !== a && null === Ch(a)) {
                b.child = e;
                break;
              }
              a = e.sibling;
              e.sibling = c;
              c = e;
              e = a;
            }
            wj(b, true, c, null, f);
            break;
          case "together":
            wj(b, false, null, null, void 0);
            break;
          default:
            b.memoizedState = null;
        }
        return b.child;
      }
      function ij(a, b) {
        0 === (b.mode & 1) && null !== a && (a.alternate = null, b.alternate = null, b.flags |= 2);
      }
      function Zi(a, b, c) {
        null !== a && (b.dependencies = a.dependencies);
        rh |= b.lanes;
        if (0 === (c & b.childLanes)) return null;
        if (null !== a && b.child !== a.child) throw Error(p(153));
        if (null !== b.child) {
          a = b.child;
          c = Pg(a, a.pendingProps);
          b.child = c;
          for (c.return = b; null !== a.sibling; ) a = a.sibling, c = c.sibling = Pg(a, a.pendingProps), c.return = b;
          c.sibling = null;
        }
        return b.child;
      }
      function yj(a, b, c) {
        switch (b.tag) {
          case 3:
            kj(b);
            Ig();
            break;
          case 5:
            Ah(b);
            break;
          case 1:
            Zf(b.type) && cg(b);
            break;
          case 4:
            yh(b, b.stateNode.containerInfo);
            break;
          case 10:
            var d = b.type._context, e = b.memoizedProps.value;
            G(Wg, d._currentValue);
            d._currentValue = e;
            break;
          case 13:
            d = b.memoizedState;
            if (null !== d) {
              if (null !== d.dehydrated) return G(L, L.current & 1), b.flags |= 128, null;
              if (0 !== (c & b.child.childLanes)) return oj(a, b, c);
              G(L, L.current & 1);
              a = Zi(a, b, c);
              return null !== a ? a.sibling : null;
            }
            G(L, L.current & 1);
            break;
          case 19:
            d = 0 !== (c & b.childLanes);
            if (0 !== (a.flags & 128)) {
              if (d) return xj(a, b, c);
              b.flags |= 128;
            }
            e = b.memoizedState;
            null !== e && (e.rendering = null, e.tail = null, e.lastEffect = null);
            G(L, L.current);
            if (d) break;
            else return null;
          case 22:
          case 23:
            return b.lanes = 0, dj(a, b, c);
        }
        return Zi(a, b, c);
      }
      var zj;
      var Aj;
      var Bj;
      var Cj;
      zj = function(a, b) {
        for (var c = b.child; null !== c; ) {
          if (5 === c.tag || 6 === c.tag) a.appendChild(c.stateNode);
          else if (4 !== c.tag && null !== c.child) {
            c.child.return = c;
            c = c.child;
            continue;
          }
          if (c === b) break;
          for (; null === c.sibling; ) {
            if (null === c.return || c.return === b) return;
            c = c.return;
          }
          c.sibling.return = c.return;
          c = c.sibling;
        }
      };
      Aj = function() {
      };
      Bj = function(a, b, c, d) {
        var e = a.memoizedProps;
        if (e !== d) {
          a = b.stateNode;
          xh(uh.current);
          var f = null;
          switch (c) {
            case "input":
              e = Ya(a, e);
              d = Ya(a, d);
              f = [];
              break;
            case "select":
              e = A({}, e, { value: void 0 });
              d = A({}, d, { value: void 0 });
              f = [];
              break;
            case "textarea":
              e = gb(a, e);
              d = gb(a, d);
              f = [];
              break;
            default:
              "function" !== typeof e.onClick && "function" === typeof d.onClick && (a.onclick = Bf);
          }
          ub(c, d);
          var g;
          c = null;
          for (l in e) if (!d.hasOwnProperty(l) && e.hasOwnProperty(l) && null != e[l]) if ("style" === l) {
            var h = e[l];
            for (g in h) h.hasOwnProperty(g) && (c || (c = {}), c[g] = "");
          } else "dangerouslySetInnerHTML" !== l && "children" !== l && "suppressContentEditableWarning" !== l && "suppressHydrationWarning" !== l && "autoFocus" !== l && (ea.hasOwnProperty(l) ? f || (f = []) : (f = f || []).push(l, null));
          for (l in d) {
            var k = d[l];
            h = null != e ? e[l] : void 0;
            if (d.hasOwnProperty(l) && k !== h && (null != k || null != h)) if ("style" === l) if (h) {
              for (g in h) !h.hasOwnProperty(g) || k && k.hasOwnProperty(g) || (c || (c = {}), c[g] = "");
              for (g in k) k.hasOwnProperty(g) && h[g] !== k[g] && (c || (c = {}), c[g] = k[g]);
            } else c || (f || (f = []), f.push(
              l,
              c
            )), c = k;
            else "dangerouslySetInnerHTML" === l ? (k = k ? k.__html : void 0, h = h ? h.__html : void 0, null != k && h !== k && (f = f || []).push(l, k)) : "children" === l ? "string" !== typeof k && "number" !== typeof k || (f = f || []).push(l, "" + k) : "suppressContentEditableWarning" !== l && "suppressHydrationWarning" !== l && (ea.hasOwnProperty(l) ? (null != k && "onScroll" === l && D("scroll", a), f || h === k || (f = [])) : (f = f || []).push(l, k));
          }
          c && (f = f || []).push("style", c);
          var l = f;
          if (b.updateQueue = l) b.flags |= 4;
        }
      };
      Cj = function(a, b, c, d) {
        c !== d && (b.flags |= 4);
      };
      function Dj(a, b) {
        if (!I) switch (a.tailMode) {
          case "hidden":
            b = a.tail;
            for (var c = null; null !== b; ) null !== b.alternate && (c = b), b = b.sibling;
            null === c ? a.tail = null : c.sibling = null;
            break;
          case "collapsed":
            c = a.tail;
            for (var d = null; null !== c; ) null !== c.alternate && (d = c), c = c.sibling;
            null === d ? b || null === a.tail ? a.tail = null : a.tail.sibling = null : d.sibling = null;
        }
      }
      function S(a) {
        var b = null !== a.alternate && a.alternate.child === a.child, c = 0, d = 0;
        if (b) for (var e = a.child; null !== e; ) c |= e.lanes | e.childLanes, d |= e.subtreeFlags & 14680064, d |= e.flags & 14680064, e.return = a, e = e.sibling;
        else for (e = a.child; null !== e; ) c |= e.lanes | e.childLanes, d |= e.subtreeFlags, d |= e.flags, e.return = a, e = e.sibling;
        a.subtreeFlags |= d;
        a.childLanes = c;
        return b;
      }
      function Ej(a, b, c) {
        var d = b.pendingProps;
        wg(b);
        switch (b.tag) {
          case 2:
          case 16:
          case 15:
          case 0:
          case 11:
          case 7:
          case 8:
          case 12:
          case 9:
          case 14:
            return S(b), null;
          case 1:
            return Zf(b.type) && $f(), S(b), null;
          case 3:
            d = b.stateNode;
            zh();
            E(Wf);
            E(H);
            Eh();
            d.pendingContext && (d.context = d.pendingContext, d.pendingContext = null);
            if (null === a || null === a.child) Gg(b) ? b.flags |= 4 : null === a || a.memoizedState.isDehydrated && 0 === (b.flags & 256) || (b.flags |= 1024, null !== zg && (Fj(zg), zg = null));
            Aj(a, b);
            S(b);
            return null;
          case 5:
            Bh(b);
            var e = xh(wh.current);
            c = b.type;
            if (null !== a && null != b.stateNode) Bj(a, b, c, d, e), a.ref !== b.ref && (b.flags |= 512, b.flags |= 2097152);
            else {
              if (!d) {
                if (null === b.stateNode) throw Error(p(166));
                S(b);
                return null;
              }
              a = xh(uh.current);
              if (Gg(b)) {
                d = b.stateNode;
                c = b.type;
                var f = b.memoizedProps;
                d[Of] = b;
                d[Pf] = f;
                a = 0 !== (b.mode & 1);
                switch (c) {
                  case "dialog":
                    D("cancel", d);
                    D("close", d);
                    break;
                  case "iframe":
                  case "object":
                  case "embed":
                    D("load", d);
                    break;
                  case "video":
                  case "audio":
                    for (e = 0; e < lf.length; e++) D(lf[e], d);
                    break;
                  case "source":
                    D("error", d);
                    break;
                  case "img":
                  case "image":
                  case "link":
                    D(
                      "error",
                      d
                    );
                    D("load", d);
                    break;
                  case "details":
                    D("toggle", d);
                    break;
                  case "input":
                    Za(d, f);
                    D("invalid", d);
                    break;
                  case "select":
                    d._wrapperState = { wasMultiple: !!f.multiple };
                    D("invalid", d);
                    break;
                  case "textarea":
                    hb(d, f), D("invalid", d);
                }
                ub(c, f);
                e = null;
                for (var g in f) if (f.hasOwnProperty(g)) {
                  var h = f[g];
                  "children" === g ? "string" === typeof h ? d.textContent !== h && (true !== f.suppressHydrationWarning && Af(d.textContent, h, a), e = ["children", h]) : "number" === typeof h && d.textContent !== "" + h && (true !== f.suppressHydrationWarning && Af(
                    d.textContent,
                    h,
                    a
                  ), e = ["children", "" + h]) : ea.hasOwnProperty(g) && null != h && "onScroll" === g && D("scroll", d);
                }
                switch (c) {
                  case "input":
                    Va(d);
                    db(d, f, true);
                    break;
                  case "textarea":
                    Va(d);
                    jb(d);
                    break;
                  case "select":
                  case "option":
                    break;
                  default:
                    "function" === typeof f.onClick && (d.onclick = Bf);
                }
                d = e;
                b.updateQueue = d;
                null !== d && (b.flags |= 4);
              } else {
                g = 9 === e.nodeType ? e : e.ownerDocument;
                "http://www.w3.org/1999/xhtml" === a && (a = kb(c));
                "http://www.w3.org/1999/xhtml" === a ? "script" === c ? (a = g.createElement("div"), a.innerHTML = "<script><\/script>", a = a.removeChild(a.firstChild)) : "string" === typeof d.is ? a = g.createElement(c, { is: d.is }) : (a = g.createElement(c), "select" === c && (g = a, d.multiple ? g.multiple = true : d.size && (g.size = d.size))) : a = g.createElementNS(a, c);
                a[Of] = b;
                a[Pf] = d;
                zj(a, b, false, false);
                b.stateNode = a;
                a: {
                  g = vb(c, d);
                  switch (c) {
                    case "dialog":
                      D("cancel", a);
                      D("close", a);
                      e = d;
                      break;
                    case "iframe":
                    case "object":
                    case "embed":
                      D("load", a);
                      e = d;
                      break;
                    case "video":
                    case "audio":
                      for (e = 0; e < lf.length; e++) D(lf[e], a);
                      e = d;
                      break;
                    case "source":
                      D("error", a);
                      e = d;
                      break;
                    case "img":
                    case "image":
                    case "link":
                      D(
                        "error",
                        a
                      );
                      D("load", a);
                      e = d;
                      break;
                    case "details":
                      D("toggle", a);
                      e = d;
                      break;
                    case "input":
                      Za(a, d);
                      e = Ya(a, d);
                      D("invalid", a);
                      break;
                    case "option":
                      e = d;
                      break;
                    case "select":
                      a._wrapperState = { wasMultiple: !!d.multiple };
                      e = A({}, d, { value: void 0 });
                      D("invalid", a);
                      break;
                    case "textarea":
                      hb(a, d);
                      e = gb(a, d);
                      D("invalid", a);
                      break;
                    default:
                      e = d;
                  }
                  ub(c, e);
                  h = e;
                  for (f in h) if (h.hasOwnProperty(f)) {
                    var k = h[f];
                    "style" === f ? sb(a, k) : "dangerouslySetInnerHTML" === f ? (k = k ? k.__html : void 0, null != k && nb(a, k)) : "children" === f ? "string" === typeof k ? ("textarea" !== c || "" !== k) && ob(a, k) : "number" === typeof k && ob(a, "" + k) : "suppressContentEditableWarning" !== f && "suppressHydrationWarning" !== f && "autoFocus" !== f && (ea.hasOwnProperty(f) ? null != k && "onScroll" === f && D("scroll", a) : null != k && ta(a, f, k, g));
                  }
                  switch (c) {
                    case "input":
                      Va(a);
                      db(a, d, false);
                      break;
                    case "textarea":
                      Va(a);
                      jb(a);
                      break;
                    case "option":
                      null != d.value && a.setAttribute("value", "" + Sa(d.value));
                      break;
                    case "select":
                      a.multiple = !!d.multiple;
                      f = d.value;
                      null != f ? fb(a, !!d.multiple, f, false) : null != d.defaultValue && fb(
                        a,
                        !!d.multiple,
                        d.defaultValue,
                        true
                      );
                      break;
                    default:
                      "function" === typeof e.onClick && (a.onclick = Bf);
                  }
                  switch (c) {
                    case "button":
                    case "input":
                    case "select":
                    case "textarea":
                      d = !!d.autoFocus;
                      break a;
                    case "img":
                      d = true;
                      break a;
                    default:
                      d = false;
                  }
                }
                d && (b.flags |= 4);
              }
              null !== b.ref && (b.flags |= 512, b.flags |= 2097152);
            }
            S(b);
            return null;
          case 6:
            if (a && null != b.stateNode) Cj(a, b, a.memoizedProps, d);
            else {
              if ("string" !== typeof d && null === b.stateNode) throw Error(p(166));
              c = xh(wh.current);
              xh(uh.current);
              if (Gg(b)) {
                d = b.stateNode;
                c = b.memoizedProps;
                d[Of] = b;
                if (f = d.nodeValue !== c) {
                  if (a = xg, null !== a) switch (a.tag) {
                    case 3:
                      Af(d.nodeValue, c, 0 !== (a.mode & 1));
                      break;
                    case 5:
                      true !== a.memoizedProps.suppressHydrationWarning && Af(d.nodeValue, c, 0 !== (a.mode & 1));
                  }
                }
                f && (b.flags |= 4);
              } else d = (9 === c.nodeType ? c : c.ownerDocument).createTextNode(d), d[Of] = b, b.stateNode = d;
            }
            S(b);
            return null;
          case 13:
            E(L);
            d = b.memoizedState;
            if (null === a || null !== a.memoizedState && null !== a.memoizedState.dehydrated) {
              if (I && null !== yg && 0 !== (b.mode & 1) && 0 === (b.flags & 128)) Hg(), Ig(), b.flags |= 98560, f = false;
              else if (f = Gg(b), null !== d && null !== d.dehydrated) {
                if (null === a) {
                  if (!f) throw Error(p(318));
                  f = b.memoizedState;
                  f = null !== f ? f.dehydrated : null;
                  if (!f) throw Error(p(317));
                  f[Of] = b;
                } else Ig(), 0 === (b.flags & 128) && (b.memoizedState = null), b.flags |= 4;
                S(b);
                f = false;
              } else null !== zg && (Fj(zg), zg = null), f = true;
              if (!f) return b.flags & 65536 ? b : null;
            }
            if (0 !== (b.flags & 128)) return b.lanes = c, b;
            d = null !== d;
            d !== (null !== a && null !== a.memoizedState) && d && (b.child.flags |= 8192, 0 !== (b.mode & 1) && (null === a || 0 !== (L.current & 1) ? 0 === T && (T = 3) : tj()));
            null !== b.updateQueue && (b.flags |= 4);
            S(b);
            return null;
          case 4:
            return zh(), Aj(a, b), null === a && sf(b.stateNode.containerInfo), S(b), null;
          case 10:
            return ah(b.type._context), S(b), null;
          case 17:
            return Zf(b.type) && $f(), S(b), null;
          case 19:
            E(L);
            f = b.memoizedState;
            if (null === f) return S(b), null;
            d = 0 !== (b.flags & 128);
            g = f.rendering;
            if (null === g) if (d) Dj(f, false);
            else {
              if (0 !== T || null !== a && 0 !== (a.flags & 128)) for (a = b.child; null !== a; ) {
                g = Ch(a);
                if (null !== g) {
                  b.flags |= 128;
                  Dj(f, false);
                  d = g.updateQueue;
                  null !== d && (b.updateQueue = d, b.flags |= 4);
                  b.subtreeFlags = 0;
                  d = c;
                  for (c = b.child; null !== c; ) f = c, a = d, f.flags &= 14680066, g = f.alternate, null === g ? (f.childLanes = 0, f.lanes = a, f.child = null, f.subtreeFlags = 0, f.memoizedProps = null, f.memoizedState = null, f.updateQueue = null, f.dependencies = null, f.stateNode = null) : (f.childLanes = g.childLanes, f.lanes = g.lanes, f.child = g.child, f.subtreeFlags = 0, f.deletions = null, f.memoizedProps = g.memoizedProps, f.memoizedState = g.memoizedState, f.updateQueue = g.updateQueue, f.type = g.type, a = g.dependencies, f.dependencies = null === a ? null : { lanes: a.lanes, firstContext: a.firstContext }), c = c.sibling;
                  G(L, L.current & 1 | 2);
                  return b.child;
                }
                a = a.sibling;
              }
              null !== f.tail && B() > Gj && (b.flags |= 128, d = true, Dj(f, false), b.lanes = 4194304);
            }
            else {
              if (!d) if (a = Ch(g), null !== a) {
                if (b.flags |= 128, d = true, c = a.updateQueue, null !== c && (b.updateQueue = c, b.flags |= 4), Dj(f, true), null === f.tail && "hidden" === f.tailMode && !g.alternate && !I) return S(b), null;
              } else 2 * B() - f.renderingStartTime > Gj && 1073741824 !== c && (b.flags |= 128, d = true, Dj(f, false), b.lanes = 4194304);
              f.isBackwards ? (g.sibling = b.child, b.child = g) : (c = f.last, null !== c ? c.sibling = g : b.child = g, f.last = g);
            }
            if (null !== f.tail) return b = f.tail, f.rendering = b, f.tail = b.sibling, f.renderingStartTime = B(), b.sibling = null, c = L.current, G(L, d ? c & 1 | 2 : c & 1), b;
            S(b);
            return null;
          case 22:
          case 23:
            return Hj(), d = null !== b.memoizedState, null !== a && null !== a.memoizedState !== d && (b.flags |= 8192), d && 0 !== (b.mode & 1) ? 0 !== (fj & 1073741824) && (S(b), b.subtreeFlags & 6 && (b.flags |= 8192)) : S(b), null;
          case 24:
            return null;
          case 25:
            return null;
        }
        throw Error(p(156, b.tag));
      }
      function Ij(a, b) {
        wg(b);
        switch (b.tag) {
          case 1:
            return Zf(b.type) && $f(), a = b.flags, a & 65536 ? (b.flags = a & -65537 | 128, b) : null;
          case 3:
            return zh(), E(Wf), E(H), Eh(), a = b.flags, 0 !== (a & 65536) && 0 === (a & 128) ? (b.flags = a & -65537 | 128, b) : null;
          case 5:
            return Bh(b), null;
          case 13:
            E(L);
            a = b.memoizedState;
            if (null !== a && null !== a.dehydrated) {
              if (null === b.alternate) throw Error(p(340));
              Ig();
            }
            a = b.flags;
            return a & 65536 ? (b.flags = a & -65537 | 128, b) : null;
          case 19:
            return E(L), null;
          case 4:
            return zh(), null;
          case 10:
            return ah(b.type._context), null;
          case 22:
          case 23:
            return Hj(), null;
          case 24:
            return null;
          default:
            return null;
        }
      }
      var Jj = false;
      var U = false;
      var Kj = "function" === typeof WeakSet ? WeakSet : Set;
      var V = null;
      function Lj(a, b) {
        var c = a.ref;
        if (null !== c) if ("function" === typeof c) try {
          c(null);
        } catch (d) {
          W(a, b, d);
        }
        else c.current = null;
      }
      function Mj(a, b, c) {
        try {
          c();
        } catch (d) {
          W(a, b, d);
        }
      }
      var Nj = false;
      function Oj(a, b) {
        Cf = dd;
        a = Me();
        if (Ne(a)) {
          if ("selectionStart" in a) var c = { start: a.selectionStart, end: a.selectionEnd };
          else a: {
            c = (c = a.ownerDocument) && c.defaultView || window;
            var d = c.getSelection && c.getSelection();
            if (d && 0 !== d.rangeCount) {
              c = d.anchorNode;
              var e = d.anchorOffset, f = d.focusNode;
              d = d.focusOffset;
              try {
                c.nodeType, f.nodeType;
              } catch (F) {
                c = null;
                break a;
              }
              var g = 0, h = -1, k = -1, l = 0, m = 0, q = a, r = null;
              b: for (; ; ) {
                for (var y; ; ) {
                  q !== c || 0 !== e && 3 !== q.nodeType || (h = g + e);
                  q !== f || 0 !== d && 3 !== q.nodeType || (k = g + d);
                  3 === q.nodeType && (g += q.nodeValue.length);
                  if (null === (y = q.firstChild)) break;
                  r = q;
                  q = y;
                }
                for (; ; ) {
                  if (q === a) break b;
                  r === c && ++l === e && (h = g);
                  r === f && ++m === d && (k = g);
                  if (null !== (y = q.nextSibling)) break;
                  q = r;
                  r = q.parentNode;
                }
                q = y;
              }
              c = -1 === h || -1 === k ? null : { start: h, end: k };
            } else c = null;
          }
          c = c || { start: 0, end: 0 };
        } else c = null;
        Df = { focusedElem: a, selectionRange: c };
        dd = false;
        for (V = b; null !== V; ) if (b = V, a = b.child, 0 !== (b.subtreeFlags & 1028) && null !== a) a.return = b, V = a;
        else for (; null !== V; ) {
          b = V;
          try {
            var n = b.alternate;
            if (0 !== (b.flags & 1024)) switch (b.tag) {
              case 0:
              case 11:
              case 15:
                break;
              case 1:
                if (null !== n) {
                  var t = n.memoizedProps, J = n.memoizedState, x = b.stateNode, w = x.getSnapshotBeforeUpdate(b.elementType === b.type ? t : Ci(b.type, t), J);
                  x.__reactInternalSnapshotBeforeUpdate = w;
                }
                break;
              case 3:
                var u = b.stateNode.containerInfo;
                1 === u.nodeType ? u.textContent = "" : 9 === u.nodeType && u.documentElement && u.removeChild(u.documentElement);
                break;
              case 5:
              case 6:
              case 4:
              case 17:
                break;
              default:
                throw Error(p(163));
            }
          } catch (F) {
            W(b, b.return, F);
          }
          a = b.sibling;
          if (null !== a) {
            a.return = b.return;
            V = a;
            break;
          }
          V = b.return;
        }
        n = Nj;
        Nj = false;
        return n;
      }
      function Pj(a, b, c) {
        var d = b.updateQueue;
        d = null !== d ? d.lastEffect : null;
        if (null !== d) {
          var e = d = d.next;
          do {
            if ((e.tag & a) === a) {
              var f = e.destroy;
              e.destroy = void 0;
              void 0 !== f && Mj(b, c, f);
            }
            e = e.next;
          } while (e !== d);
        }
      }
      function Qj(a, b) {
        b = b.updateQueue;
        b = null !== b ? b.lastEffect : null;
        if (null !== b) {
          var c = b = b.next;
          do {
            if ((c.tag & a) === a) {
              var d = c.create;
              c.destroy = d();
            }
            c = c.next;
          } while (c !== b);
        }
      }
      function Rj(a) {
        var b = a.ref;
        if (null !== b) {
          var c = a.stateNode;
          switch (a.tag) {
            case 5:
              a = c;
              break;
            default:
              a = c;
          }
          "function" === typeof b ? b(a) : b.current = a;
        }
      }
      function Sj(a) {
        var b = a.alternate;
        null !== b && (a.alternate = null, Sj(b));
        a.child = null;
        a.deletions = null;
        a.sibling = null;
        5 === a.tag && (b = a.stateNode, null !== b && (delete b[Of], delete b[Pf], delete b[of], delete b[Qf], delete b[Rf]));
        a.stateNode = null;
        a.return = null;
        a.dependencies = null;
        a.memoizedProps = null;
        a.memoizedState = null;
        a.pendingProps = null;
        a.stateNode = null;
        a.updateQueue = null;
      }
      function Tj(a) {
        return 5 === a.tag || 3 === a.tag || 4 === a.tag;
      }
      function Uj(a) {
        a: for (; ; ) {
          for (; null === a.sibling; ) {
            if (null === a.return || Tj(a.return)) return null;
            a = a.return;
          }
          a.sibling.return = a.return;
          for (a = a.sibling; 5 !== a.tag && 6 !== a.tag && 18 !== a.tag; ) {
            if (a.flags & 2) continue a;
            if (null === a.child || 4 === a.tag) continue a;
            else a.child.return = a, a = a.child;
          }
          if (!(a.flags & 2)) return a.stateNode;
        }
      }
      function Vj(a, b, c) {
        var d = a.tag;
        if (5 === d || 6 === d) a = a.stateNode, b ? 8 === c.nodeType ? c.parentNode.insertBefore(a, b) : c.insertBefore(a, b) : (8 === c.nodeType ? (b = c.parentNode, b.insertBefore(a, c)) : (b = c, b.appendChild(a)), c = c._reactRootContainer, null !== c && void 0 !== c || null !== b.onclick || (b.onclick = Bf));
        else if (4 !== d && (a = a.child, null !== a)) for (Vj(a, b, c), a = a.sibling; null !== a; ) Vj(a, b, c), a = a.sibling;
      }
      function Wj(a, b, c) {
        var d = a.tag;
        if (5 === d || 6 === d) a = a.stateNode, b ? c.insertBefore(a, b) : c.appendChild(a);
        else if (4 !== d && (a = a.child, null !== a)) for (Wj(a, b, c), a = a.sibling; null !== a; ) Wj(a, b, c), a = a.sibling;
      }
      var X = null;
      var Xj = false;
      function Yj(a, b, c) {
        for (c = c.child; null !== c; ) Zj(a, b, c), c = c.sibling;
      }
      function Zj(a, b, c) {
        if (lc && "function" === typeof lc.onCommitFiberUnmount) try {
          lc.onCommitFiberUnmount(kc, c);
        } catch (h) {
        }
        switch (c.tag) {
          case 5:
            U || Lj(c, b);
          case 6:
            var d = X, e = Xj;
            X = null;
            Yj(a, b, c);
            X = d;
            Xj = e;
            null !== X && (Xj ? (a = X, c = c.stateNode, 8 === a.nodeType ? a.parentNode.removeChild(c) : a.removeChild(c)) : X.removeChild(c.stateNode));
            break;
          case 18:
            null !== X && (Xj ? (a = X, c = c.stateNode, 8 === a.nodeType ? Kf(a.parentNode, c) : 1 === a.nodeType && Kf(a, c), bd(a)) : Kf(X, c.stateNode));
            break;
          case 4:
            d = X;
            e = Xj;
            X = c.stateNode.containerInfo;
            Xj = true;
            Yj(a, b, c);
            X = d;
            Xj = e;
            break;
          case 0:
          case 11:
          case 14:
          case 15:
            if (!U && (d = c.updateQueue, null !== d && (d = d.lastEffect, null !== d))) {
              e = d = d.next;
              do {
                var f = e, g = f.destroy;
                f = f.tag;
                void 0 !== g && (0 !== (f & 2) ? Mj(c, b, g) : 0 !== (f & 4) && Mj(c, b, g));
                e = e.next;
              } while (e !== d);
            }
            Yj(a, b, c);
            break;
          case 1:
            if (!U && (Lj(c, b), d = c.stateNode, "function" === typeof d.componentWillUnmount)) try {
              d.props = c.memoizedProps, d.state = c.memoizedState, d.componentWillUnmount();
            } catch (h) {
              W(c, b, h);
            }
            Yj(a, b, c);
            break;
          case 21:
            Yj(a, b, c);
            break;
          case 22:
            c.mode & 1 ? (U = (d = U) || null !== c.memoizedState, Yj(a, b, c), U = d) : Yj(a, b, c);
            break;
          default:
            Yj(a, b, c);
        }
      }
      function ak(a) {
        var b = a.updateQueue;
        if (null !== b) {
          a.updateQueue = null;
          var c = a.stateNode;
          null === c && (c = a.stateNode = new Kj());
          b.forEach(function(b2) {
            var d = bk.bind(null, a, b2);
            c.has(b2) || (c.add(b2), b2.then(d, d));
          });
        }
      }
      function ck(a, b) {
        var c = b.deletions;
        if (null !== c) for (var d = 0; d < c.length; d++) {
          var e = c[d];
          try {
            var f = a, g = b, h = g;
            a: for (; null !== h; ) {
              switch (h.tag) {
                case 5:
                  X = h.stateNode;
                  Xj = false;
                  break a;
                case 3:
                  X = h.stateNode.containerInfo;
                  Xj = true;
                  break a;
                case 4:
                  X = h.stateNode.containerInfo;
                  Xj = true;
                  break a;
              }
              h = h.return;
            }
            if (null === X) throw Error(p(160));
            Zj(f, g, e);
            X = null;
            Xj = false;
            var k = e.alternate;
            null !== k && (k.return = null);
            e.return = null;
          } catch (l) {
            W(e, b, l);
          }
        }
        if (b.subtreeFlags & 12854) for (b = b.child; null !== b; ) dk(b, a), b = b.sibling;
      }
      function dk(a, b) {
        var c = a.alternate, d = a.flags;
        switch (a.tag) {
          case 0:
          case 11:
          case 14:
          case 15:
            ck(b, a);
            ek(a);
            if (d & 4) {
              try {
                Pj(3, a, a.return), Qj(3, a);
              } catch (t) {
                W(a, a.return, t);
              }
              try {
                Pj(5, a, a.return);
              } catch (t) {
                W(a, a.return, t);
              }
            }
            break;
          case 1:
            ck(b, a);
            ek(a);
            d & 512 && null !== c && Lj(c, c.return);
            break;
          case 5:
            ck(b, a);
            ek(a);
            d & 512 && null !== c && Lj(c, c.return);
            if (a.flags & 32) {
              var e = a.stateNode;
              try {
                ob(e, "");
              } catch (t) {
                W(a, a.return, t);
              }
            }
            if (d & 4 && (e = a.stateNode, null != e)) {
              var f = a.memoizedProps, g = null !== c ? c.memoizedProps : f, h = a.type, k = a.updateQueue;
              a.updateQueue = null;
              if (null !== k) try {
                "input" === h && "radio" === f.type && null != f.name && ab(e, f);
                vb(h, g);
                var l = vb(h, f);
                for (g = 0; g < k.length; g += 2) {
                  var m = k[g], q = k[g + 1];
                  "style" === m ? sb(e, q) : "dangerouslySetInnerHTML" === m ? nb(e, q) : "children" === m ? ob(e, q) : ta(e, m, q, l);
                }
                switch (h) {
                  case "input":
                    bb(e, f);
                    break;
                  case "textarea":
                    ib(e, f);
                    break;
                  case "select":
                    var r = e._wrapperState.wasMultiple;
                    e._wrapperState.wasMultiple = !!f.multiple;
                    var y = f.value;
                    null != y ? fb(e, !!f.multiple, y, false) : r !== !!f.multiple && (null != f.defaultValue ? fb(
                      e,
                      !!f.multiple,
                      f.defaultValue,
                      true
                    ) : fb(e, !!f.multiple, f.multiple ? [] : "", false));
                }
                e[Pf] = f;
              } catch (t) {
                W(a, a.return, t);
              }
            }
            break;
          case 6:
            ck(b, a);
            ek(a);
            if (d & 4) {
              if (null === a.stateNode) throw Error(p(162));
              e = a.stateNode;
              f = a.memoizedProps;
              try {
                e.nodeValue = f;
              } catch (t) {
                W(a, a.return, t);
              }
            }
            break;
          case 3:
            ck(b, a);
            ek(a);
            if (d & 4 && null !== c && c.memoizedState.isDehydrated) try {
              bd(b.containerInfo);
            } catch (t) {
              W(a, a.return, t);
            }
            break;
          case 4:
            ck(b, a);
            ek(a);
            break;
          case 13:
            ck(b, a);
            ek(a);
            e = a.child;
            e.flags & 8192 && (f = null !== e.memoizedState, e.stateNode.isHidden = f, !f || null !== e.alternate && null !== e.alternate.memoizedState || (fk = B()));
            d & 4 && ak(a);
            break;
          case 22:
            m = null !== c && null !== c.memoizedState;
            a.mode & 1 ? (U = (l = U) || m, ck(b, a), U = l) : ck(b, a);
            ek(a);
            if (d & 8192) {
              l = null !== a.memoizedState;
              if ((a.stateNode.isHidden = l) && !m && 0 !== (a.mode & 1)) for (V = a, m = a.child; null !== m; ) {
                for (q = V = m; null !== V; ) {
                  r = V;
                  y = r.child;
                  switch (r.tag) {
                    case 0:
                    case 11:
                    case 14:
                    case 15:
                      Pj(4, r, r.return);
                      break;
                    case 1:
                      Lj(r, r.return);
                      var n = r.stateNode;
                      if ("function" === typeof n.componentWillUnmount) {
                        d = r;
                        c = r.return;
                        try {
                          b = d, n.props = b.memoizedProps, n.state = b.memoizedState, n.componentWillUnmount();
                        } catch (t) {
                          W(d, c, t);
                        }
                      }
                      break;
                    case 5:
                      Lj(r, r.return);
                      break;
                    case 22:
                      if (null !== r.memoizedState) {
                        gk(q);
                        continue;
                      }
                  }
                  null !== y ? (y.return = r, V = y) : gk(q);
                }
                m = m.sibling;
              }
              a: for (m = null, q = a; ; ) {
                if (5 === q.tag) {
                  if (null === m) {
                    m = q;
                    try {
                      e = q.stateNode, l ? (f = e.style, "function" === typeof f.setProperty ? f.setProperty("display", "none", "important") : f.display = "none") : (h = q.stateNode, k = q.memoizedProps.style, g = void 0 !== k && null !== k && k.hasOwnProperty("display") ? k.display : null, h.style.display = rb("display", g));
                    } catch (t) {
                      W(a, a.return, t);
                    }
                  }
                } else if (6 === q.tag) {
                  if (null === m) try {
                    q.stateNode.nodeValue = l ? "" : q.memoizedProps;
                  } catch (t) {
                    W(a, a.return, t);
                  }
                } else if ((22 !== q.tag && 23 !== q.tag || null === q.memoizedState || q === a) && null !== q.child) {
                  q.child.return = q;
                  q = q.child;
                  continue;
                }
                if (q === a) break a;
                for (; null === q.sibling; ) {
                  if (null === q.return || q.return === a) break a;
                  m === q && (m = null);
                  q = q.return;
                }
                m === q && (m = null);
                q.sibling.return = q.return;
                q = q.sibling;
              }
            }
            break;
          case 19:
            ck(b, a);
            ek(a);
            d & 4 && ak(a);
            break;
          case 21:
            break;
          default:
            ck(
              b,
              a
            ), ek(a);
        }
      }
      function ek(a) {
        var b = a.flags;
        if (b & 2) {
          try {
            a: {
              for (var c = a.return; null !== c; ) {
                if (Tj(c)) {
                  var d = c;
                  break a;
                }
                c = c.return;
              }
              throw Error(p(160));
            }
            switch (d.tag) {
              case 5:
                var e = d.stateNode;
                d.flags & 32 && (ob(e, ""), d.flags &= -33);
                var f = Uj(a);
                Wj(a, f, e);
                break;
              case 3:
              case 4:
                var g = d.stateNode.containerInfo, h = Uj(a);
                Vj(a, h, g);
                break;
              default:
                throw Error(p(161));
            }
          } catch (k) {
            W(a, a.return, k);
          }
          a.flags &= -3;
        }
        b & 4096 && (a.flags &= -4097);
      }
      function hk(a, b, c) {
        V = a;
        ik(a, b, c);
      }
      function ik(a, b, c) {
        for (var d = 0 !== (a.mode & 1); null !== V; ) {
          var e = V, f = e.child;
          if (22 === e.tag && d) {
            var g = null !== e.memoizedState || Jj;
            if (!g) {
              var h = e.alternate, k = null !== h && null !== h.memoizedState || U;
              h = Jj;
              var l = U;
              Jj = g;
              if ((U = k) && !l) for (V = e; null !== V; ) g = V, k = g.child, 22 === g.tag && null !== g.memoizedState ? jk(e) : null !== k ? (k.return = g, V = k) : jk(e);
              for (; null !== f; ) V = f, ik(f, b, c), f = f.sibling;
              V = e;
              Jj = h;
              U = l;
            }
            kk(a, b, c);
          } else 0 !== (e.subtreeFlags & 8772) && null !== f ? (f.return = e, V = f) : kk(a, b, c);
        }
      }
      function kk(a) {
        for (; null !== V; ) {
          var b = V;
          if (0 !== (b.flags & 8772)) {
            var c = b.alternate;
            try {
              if (0 !== (b.flags & 8772)) switch (b.tag) {
                case 0:
                case 11:
                case 15:
                  U || Qj(5, b);
                  break;
                case 1:
                  var d = b.stateNode;
                  if (b.flags & 4 && !U) if (null === c) d.componentDidMount();
                  else {
                    var e = b.elementType === b.type ? c.memoizedProps : Ci(b.type, c.memoizedProps);
                    d.componentDidUpdate(e, c.memoizedState, d.__reactInternalSnapshotBeforeUpdate);
                  }
                  var f = b.updateQueue;
                  null !== f && sh(b, f, d);
                  break;
                case 3:
                  var g = b.updateQueue;
                  if (null !== g) {
                    c = null;
                    if (null !== b.child) switch (b.child.tag) {
                      case 5:
                        c = b.child.stateNode;
                        break;
                      case 1:
                        c = b.child.stateNode;
                    }
                    sh(b, g, c);
                  }
                  break;
                case 5:
                  var h = b.stateNode;
                  if (null === c && b.flags & 4) {
                    c = h;
                    var k = b.memoizedProps;
                    switch (b.type) {
                      case "button":
                      case "input":
                      case "select":
                      case "textarea":
                        k.autoFocus && c.focus();
                        break;
                      case "img":
                        k.src && (c.src = k.src);
                    }
                  }
                  break;
                case 6:
                  break;
                case 4:
                  break;
                case 12:
                  break;
                case 13:
                  if (null === b.memoizedState) {
                    var l = b.alternate;
                    if (null !== l) {
                      var m = l.memoizedState;
                      if (null !== m) {
                        var q = m.dehydrated;
                        null !== q && bd(q);
                      }
                    }
                  }
                  break;
                case 19:
                case 17:
                case 21:
                case 22:
                case 23:
                case 25:
                  break;
                default:
                  throw Error(p(163));
              }
              U || b.flags & 512 && Rj(b);
            } catch (r) {
              W(b, b.return, r);
            }
          }
          if (b === a) {
            V = null;
            break;
          }
          c = b.sibling;
          if (null !== c) {
            c.return = b.return;
            V = c;
            break;
          }
          V = b.return;
        }
      }
      function gk(a) {
        for (; null !== V; ) {
          var b = V;
          if (b === a) {
            V = null;
            break;
          }
          var c = b.sibling;
          if (null !== c) {
            c.return = b.return;
            V = c;
            break;
          }
          V = b.return;
        }
      }
      function jk(a) {
        for (; null !== V; ) {
          var b = V;
          try {
            switch (b.tag) {
              case 0:
              case 11:
              case 15:
                var c = b.return;
                try {
                  Qj(4, b);
                } catch (k) {
                  W(b, c, k);
                }
                break;
              case 1:
                var d = b.stateNode;
                if ("function" === typeof d.componentDidMount) {
                  var e = b.return;
                  try {
                    d.componentDidMount();
                  } catch (k) {
                    W(b, e, k);
                  }
                }
                var f = b.return;
                try {
                  Rj(b);
                } catch (k) {
                  W(b, f, k);
                }
                break;
              case 5:
                var g = b.return;
                try {
                  Rj(b);
                } catch (k) {
                  W(b, g, k);
                }
            }
          } catch (k) {
            W(b, b.return, k);
          }
          if (b === a) {
            V = null;
            break;
          }
          var h = b.sibling;
          if (null !== h) {
            h.return = b.return;
            V = h;
            break;
          }
          V = b.return;
        }
      }
      var lk = Math.ceil;
      var mk = ua.ReactCurrentDispatcher;
      var nk = ua.ReactCurrentOwner;
      var ok = ua.ReactCurrentBatchConfig;
      var K = 0;
      var Q = null;
      var Y = null;
      var Z = 0;
      var fj = 0;
      var ej = Uf(0);
      var T = 0;
      var pk = null;
      var rh = 0;
      var qk = 0;
      var rk = 0;
      var sk = null;
      var tk = null;
      var fk = 0;
      var Gj = Infinity;
      var uk = null;
      var Oi = false;
      var Pi = null;
      var Ri = null;
      var vk = false;
      var wk = null;
      var xk = 0;
      var yk = 0;
      var zk = null;
      var Ak = -1;
      var Bk = 0;
      function R() {
        return 0 !== (K & 6) ? B() : -1 !== Ak ? Ak : Ak = B();
      }
      function yi(a) {
        if (0 === (a.mode & 1)) return 1;
        if (0 !== (K & 2) && 0 !== Z) return Z & -Z;
        if (null !== Kg.transition) return 0 === Bk && (Bk = yc()), Bk;
        a = C;
        if (0 !== a) return a;
        a = window.event;
        a = void 0 === a ? 16 : jd(a.type);
        return a;
      }
      function gi(a, b, c, d) {
        if (50 < yk) throw yk = 0, zk = null, Error(p(185));
        Ac(a, c, d);
        if (0 === (K & 2) || a !== Q) a === Q && (0 === (K & 2) && (qk |= c), 4 === T && Ck(a, Z)), Dk(a, d), 1 === c && 0 === K && 0 === (b.mode & 1) && (Gj = B() + 500, fg && jg());
      }
      function Dk(a, b) {
        var c = a.callbackNode;
        wc(a, b);
        var d = uc(a, a === Q ? Z : 0);
        if (0 === d) null !== c && bc(c), a.callbackNode = null, a.callbackPriority = 0;
        else if (b = d & -d, a.callbackPriority !== b) {
          null != c && bc(c);
          if (1 === b) 0 === a.tag ? ig(Ek.bind(null, a)) : hg(Ek.bind(null, a)), Jf(function() {
            0 === (K & 6) && jg();
          }), c = null;
          else {
            switch (Dc(d)) {
              case 1:
                c = fc;
                break;
              case 4:
                c = gc;
                break;
              case 16:
                c = hc;
                break;
              case 536870912:
                c = jc;
                break;
              default:
                c = hc;
            }
            c = Fk(c, Gk.bind(null, a));
          }
          a.callbackPriority = b;
          a.callbackNode = c;
        }
      }
      function Gk(a, b) {
        Ak = -1;
        Bk = 0;
        if (0 !== (K & 6)) throw Error(p(327));
        var c = a.callbackNode;
        if (Hk() && a.callbackNode !== c) return null;
        var d = uc(a, a === Q ? Z : 0);
        if (0 === d) return null;
        if (0 !== (d & 30) || 0 !== (d & a.expiredLanes) || b) b = Ik(a, d);
        else {
          b = d;
          var e = K;
          K |= 2;
          var f = Jk();
          if (Q !== a || Z !== b) uk = null, Gj = B() + 500, Kk(a, b);
          do
            try {
              Lk();
              break;
            } catch (h) {
              Mk(a, h);
            }
          while (1);
          $g();
          mk.current = f;
          K = e;
          null !== Y ? b = 0 : (Q = null, Z = 0, b = T);
        }
        if (0 !== b) {
          2 === b && (e = xc(a), 0 !== e && (d = e, b = Nk(a, e)));
          if (1 === b) throw c = pk, Kk(a, 0), Ck(a, d), Dk(a, B()), c;
          if (6 === b) Ck(a, d);
          else {
            e = a.current.alternate;
            if (0 === (d & 30) && !Ok(e) && (b = Ik(a, d), 2 === b && (f = xc(a), 0 !== f && (d = f, b = Nk(a, f))), 1 === b)) throw c = pk, Kk(a, 0), Ck(a, d), Dk(a, B()), c;
            a.finishedWork = e;
            a.finishedLanes = d;
            switch (b) {
              case 0:
              case 1:
                throw Error(p(345));
              case 2:
                Pk(a, tk, uk);
                break;
              case 3:
                Ck(a, d);
                if ((d & 130023424) === d && (b = fk + 500 - B(), 10 < b)) {
                  if (0 !== uc(a, 0)) break;
                  e = a.suspendedLanes;
                  if ((e & d) !== d) {
                    R();
                    a.pingedLanes |= a.suspendedLanes & e;
                    break;
                  }
                  a.timeoutHandle = Ff(Pk.bind(null, a, tk, uk), b);
                  break;
                }
                Pk(a, tk, uk);
                break;
              case 4:
                Ck(a, d);
                if ((d & 4194240) === d) break;
                b = a.eventTimes;
                for (e = -1; 0 < d; ) {
                  var g = 31 - oc(d);
                  f = 1 << g;
                  g = b[g];
                  g > e && (e = g);
                  d &= ~f;
                }
                d = e;
                d = B() - d;
                d = (120 > d ? 120 : 480 > d ? 480 : 1080 > d ? 1080 : 1920 > d ? 1920 : 3e3 > d ? 3e3 : 4320 > d ? 4320 : 1960 * lk(d / 1960)) - d;
                if (10 < d) {
                  a.timeoutHandle = Ff(Pk.bind(null, a, tk, uk), d);
                  break;
                }
                Pk(a, tk, uk);
                break;
              case 5:
                Pk(a, tk, uk);
                break;
              default:
                throw Error(p(329));
            }
          }
        }
        Dk(a, B());
        return a.callbackNode === c ? Gk.bind(null, a) : null;
      }
      function Nk(a, b) {
        var c = sk;
        a.current.memoizedState.isDehydrated && (Kk(a, b).flags |= 256);
        a = Ik(a, b);
        2 !== a && (b = tk, tk = c, null !== b && Fj(b));
        return a;
      }
      function Fj(a) {
        null === tk ? tk = a : tk.push.apply(tk, a);
      }
      function Ok(a) {
        for (var b = a; ; ) {
          if (b.flags & 16384) {
            var c = b.updateQueue;
            if (null !== c && (c = c.stores, null !== c)) for (var d = 0; d < c.length; d++) {
              var e = c[d], f = e.getSnapshot;
              e = e.value;
              try {
                if (!He(f(), e)) return false;
              } catch (g) {
                return false;
              }
            }
          }
          c = b.child;
          if (b.subtreeFlags & 16384 && null !== c) c.return = b, b = c;
          else {
            if (b === a) break;
            for (; null === b.sibling; ) {
              if (null === b.return || b.return === a) return true;
              b = b.return;
            }
            b.sibling.return = b.return;
            b = b.sibling;
          }
        }
        return true;
      }
      function Ck(a, b) {
        b &= ~rk;
        b &= ~qk;
        a.suspendedLanes |= b;
        a.pingedLanes &= ~b;
        for (a = a.expirationTimes; 0 < b; ) {
          var c = 31 - oc(b), d = 1 << c;
          a[c] = -1;
          b &= ~d;
        }
      }
      function Ek(a) {
        if (0 !== (K & 6)) throw Error(p(327));
        Hk();
        var b = uc(a, 0);
        if (0 === (b & 1)) return Dk(a, B()), null;
        var c = Ik(a, b);
        if (0 !== a.tag && 2 === c) {
          var d = xc(a);
          0 !== d && (b = d, c = Nk(a, d));
        }
        if (1 === c) throw c = pk, Kk(a, 0), Ck(a, b), Dk(a, B()), c;
        if (6 === c) throw Error(p(345));
        a.finishedWork = a.current.alternate;
        a.finishedLanes = b;
        Pk(a, tk, uk);
        Dk(a, B());
        return null;
      }
      function Qk(a, b) {
        var c = K;
        K |= 1;
        try {
          return a(b);
        } finally {
          K = c, 0 === K && (Gj = B() + 500, fg && jg());
        }
      }
      function Rk(a) {
        null !== wk && 0 === wk.tag && 0 === (K & 6) && Hk();
        var b = K;
        K |= 1;
        var c = ok.transition, d = C;
        try {
          if (ok.transition = null, C = 1, a) return a();
        } finally {
          C = d, ok.transition = c, K = b, 0 === (K & 6) && jg();
        }
      }
      function Hj() {
        fj = ej.current;
        E(ej);
      }
      function Kk(a, b) {
        a.finishedWork = null;
        a.finishedLanes = 0;
        var c = a.timeoutHandle;
        -1 !== c && (a.timeoutHandle = -1, Gf(c));
        if (null !== Y) for (c = Y.return; null !== c; ) {
          var d = c;
          wg(d);
          switch (d.tag) {
            case 1:
              d = d.type.childContextTypes;
              null !== d && void 0 !== d && $f();
              break;
            case 3:
              zh();
              E(Wf);
              E(H);
              Eh();
              break;
            case 5:
              Bh(d);
              break;
            case 4:
              zh();
              break;
            case 13:
              E(L);
              break;
            case 19:
              E(L);
              break;
            case 10:
              ah(d.type._context);
              break;
            case 22:
            case 23:
              Hj();
          }
          c = c.return;
        }
        Q = a;
        Y = a = Pg(a.current, null);
        Z = fj = b;
        T = 0;
        pk = null;
        rk = qk = rh = 0;
        tk = sk = null;
        if (null !== fh) {
          for (b = 0; b < fh.length; b++) if (c = fh[b], d = c.interleaved, null !== d) {
            c.interleaved = null;
            var e = d.next, f = c.pending;
            if (null !== f) {
              var g = f.next;
              f.next = e;
              d.next = g;
            }
            c.pending = d;
          }
          fh = null;
        }
        return a;
      }
      function Mk(a, b) {
        do {
          var c = Y;
          try {
            $g();
            Fh.current = Rh;
            if (Ih) {
              for (var d = M.memoizedState; null !== d; ) {
                var e = d.queue;
                null !== e && (e.pending = null);
                d = d.next;
              }
              Ih = false;
            }
            Hh = 0;
            O = N = M = null;
            Jh = false;
            Kh = 0;
            nk.current = null;
            if (null === c || null === c.return) {
              T = 1;
              pk = b;
              Y = null;
              break;
            }
            a: {
              var f = a, g = c.return, h = c, k = b;
              b = Z;
              h.flags |= 32768;
              if (null !== k && "object" === typeof k && "function" === typeof k.then) {
                var l = k, m = h, q = m.tag;
                if (0 === (m.mode & 1) && (0 === q || 11 === q || 15 === q)) {
                  var r = m.alternate;
                  r ? (m.updateQueue = r.updateQueue, m.memoizedState = r.memoizedState, m.lanes = r.lanes) : (m.updateQueue = null, m.memoizedState = null);
                }
                var y = Ui(g);
                if (null !== y) {
                  y.flags &= -257;
                  Vi(y, g, h, f, b);
                  y.mode & 1 && Si(f, l, b);
                  b = y;
                  k = l;
                  var n = b.updateQueue;
                  if (null === n) {
                    var t = /* @__PURE__ */ new Set();
                    t.add(k);
                    b.updateQueue = t;
                  } else n.add(k);
                  break a;
                } else {
                  if (0 === (b & 1)) {
                    Si(f, l, b);
                    tj();
                    break a;
                  }
                  k = Error(p(426));
                }
              } else if (I && h.mode & 1) {
                var J = Ui(g);
                if (null !== J) {
                  0 === (J.flags & 65536) && (J.flags |= 256);
                  Vi(J, g, h, f, b);
                  Jg(Ji(k, h));
                  break a;
                }
              }
              f = k = Ji(k, h);
              4 !== T && (T = 2);
              null === sk ? sk = [f] : sk.push(f);
              f = g;
              do {
                switch (f.tag) {
                  case 3:
                    f.flags |= 65536;
                    b &= -b;
                    f.lanes |= b;
                    var x = Ni(f, k, b);
                    ph(f, x);
                    break a;
                  case 1:
                    h = k;
                    var w = f.type, u = f.stateNode;
                    if (0 === (f.flags & 128) && ("function" === typeof w.getDerivedStateFromError || null !== u && "function" === typeof u.componentDidCatch && (null === Ri || !Ri.has(u)))) {
                      f.flags |= 65536;
                      b &= -b;
                      f.lanes |= b;
                      var F = Qi(f, h, b);
                      ph(f, F);
                      break a;
                    }
                }
                f = f.return;
              } while (null !== f);
            }
            Sk(c);
          } catch (na) {
            b = na;
            Y === c && null !== c && (Y = c = c.return);
            continue;
          }
          break;
        } while (1);
      }
      function Jk() {
        var a = mk.current;
        mk.current = Rh;
        return null === a ? Rh : a;
      }
      function tj() {
        if (0 === T || 3 === T || 2 === T) T = 4;
        null === Q || 0 === (rh & 268435455) && 0 === (qk & 268435455) || Ck(Q, Z);
      }
      function Ik(a, b) {
        var c = K;
        K |= 2;
        var d = Jk();
        if (Q !== a || Z !== b) uk = null, Kk(a, b);
        do
          try {
            Tk();
            break;
          } catch (e) {
            Mk(a, e);
          }
        while (1);
        $g();
        K = c;
        mk.current = d;
        if (null !== Y) throw Error(p(261));
        Q = null;
        Z = 0;
        return T;
      }
      function Tk() {
        for (; null !== Y; ) Uk(Y);
      }
      function Lk() {
        for (; null !== Y && !cc(); ) Uk(Y);
      }
      function Uk(a) {
        var b = Vk(a.alternate, a, fj);
        a.memoizedProps = a.pendingProps;
        null === b ? Sk(a) : Y = b;
        nk.current = null;
      }
      function Sk(a) {
        var b = a;
        do {
          var c = b.alternate;
          a = b.return;
          if (0 === (b.flags & 32768)) {
            if (c = Ej(c, b, fj), null !== c) {
              Y = c;
              return;
            }
          } else {
            c = Ij(c, b);
            if (null !== c) {
              c.flags &= 32767;
              Y = c;
              return;
            }
            if (null !== a) a.flags |= 32768, a.subtreeFlags = 0, a.deletions = null;
            else {
              T = 6;
              Y = null;
              return;
            }
          }
          b = b.sibling;
          if (null !== b) {
            Y = b;
            return;
          }
          Y = b = a;
        } while (null !== b);
        0 === T && (T = 5);
      }
      function Pk(a, b, c) {
        var d = C, e = ok.transition;
        try {
          ok.transition = null, C = 1, Wk(a, b, c, d);
        } finally {
          ok.transition = e, C = d;
        }
        return null;
      }
      function Wk(a, b, c, d) {
        do
          Hk();
        while (null !== wk);
        if (0 !== (K & 6)) throw Error(p(327));
        c = a.finishedWork;
        var e = a.finishedLanes;
        if (null === c) return null;
        a.finishedWork = null;
        a.finishedLanes = 0;
        if (c === a.current) throw Error(p(177));
        a.callbackNode = null;
        a.callbackPriority = 0;
        var f = c.lanes | c.childLanes;
        Bc(a, f);
        a === Q && (Y = Q = null, Z = 0);
        0 === (c.subtreeFlags & 2064) && 0 === (c.flags & 2064) || vk || (vk = true, Fk(hc, function() {
          Hk();
          return null;
        }));
        f = 0 !== (c.flags & 15990);
        if (0 !== (c.subtreeFlags & 15990) || f) {
          f = ok.transition;
          ok.transition = null;
          var g = C;
          C = 1;
          var h = K;
          K |= 4;
          nk.current = null;
          Oj(a, c);
          dk(c, a);
          Oe(Df);
          dd = !!Cf;
          Df = Cf = null;
          a.current = c;
          hk(c, a, e);
          dc();
          K = h;
          C = g;
          ok.transition = f;
        } else a.current = c;
        vk && (vk = false, wk = a, xk = e);
        f = a.pendingLanes;
        0 === f && (Ri = null);
        mc(c.stateNode, d);
        Dk(a, B());
        if (null !== b) for (d = a.onRecoverableError, c = 0; c < b.length; c++) e = b[c], d(e.value, { componentStack: e.stack, digest: e.digest });
        if (Oi) throw Oi = false, a = Pi, Pi = null, a;
        0 !== (xk & 1) && 0 !== a.tag && Hk();
        f = a.pendingLanes;
        0 !== (f & 1) ? a === zk ? yk++ : (yk = 0, zk = a) : yk = 0;
        jg();
        return null;
      }
      function Hk() {
        if (null !== wk) {
          var a = Dc(xk), b = ok.transition, c = C;
          try {
            ok.transition = null;
            C = 16 > a ? 16 : a;
            if (null === wk) var d = false;
            else {
              a = wk;
              wk = null;
              xk = 0;
              if (0 !== (K & 6)) throw Error(p(331));
              var e = K;
              K |= 4;
              for (V = a.current; null !== V; ) {
                var f = V, g = f.child;
                if (0 !== (V.flags & 16)) {
                  var h = f.deletions;
                  if (null !== h) {
                    for (var k = 0; k < h.length; k++) {
                      var l = h[k];
                      for (V = l; null !== V; ) {
                        var m = V;
                        switch (m.tag) {
                          case 0:
                          case 11:
                          case 15:
                            Pj(8, m, f);
                        }
                        var q = m.child;
                        if (null !== q) q.return = m, V = q;
                        else for (; null !== V; ) {
                          m = V;
                          var r = m.sibling, y = m.return;
                          Sj(m);
                          if (m === l) {
                            V = null;
                            break;
                          }
                          if (null !== r) {
                            r.return = y;
                            V = r;
                            break;
                          }
                          V = y;
                        }
                      }
                    }
                    var n = f.alternate;
                    if (null !== n) {
                      var t = n.child;
                      if (null !== t) {
                        n.child = null;
                        do {
                          var J = t.sibling;
                          t.sibling = null;
                          t = J;
                        } while (null !== t);
                      }
                    }
                    V = f;
                  }
                }
                if (0 !== (f.subtreeFlags & 2064) && null !== g) g.return = f, V = g;
                else b: for (; null !== V; ) {
                  f = V;
                  if (0 !== (f.flags & 2048)) switch (f.tag) {
                    case 0:
                    case 11:
                    case 15:
                      Pj(9, f, f.return);
                  }
                  var x = f.sibling;
                  if (null !== x) {
                    x.return = f.return;
                    V = x;
                    break b;
                  }
                  V = f.return;
                }
              }
              var w = a.current;
              for (V = w; null !== V; ) {
                g = V;
                var u = g.child;
                if (0 !== (g.subtreeFlags & 2064) && null !== u) u.return = g, V = u;
                else b: for (g = w; null !== V; ) {
                  h = V;
                  if (0 !== (h.flags & 2048)) try {
                    switch (h.tag) {
                      case 0:
                      case 11:
                      case 15:
                        Qj(9, h);
                    }
                  } catch (na) {
                    W(h, h.return, na);
                  }
                  if (h === g) {
                    V = null;
                    break b;
                  }
                  var F = h.sibling;
                  if (null !== F) {
                    F.return = h.return;
                    V = F;
                    break b;
                  }
                  V = h.return;
                }
              }
              K = e;
              jg();
              if (lc && "function" === typeof lc.onPostCommitFiberRoot) try {
                lc.onPostCommitFiberRoot(kc, a);
              } catch (na) {
              }
              d = true;
            }
            return d;
          } finally {
            C = c, ok.transition = b;
          }
        }
        return false;
      }
      function Xk(a, b, c) {
        b = Ji(c, b);
        b = Ni(a, b, 1);
        a = nh(a, b, 1);
        b = R();
        null !== a && (Ac(a, 1, b), Dk(a, b));
      }
      function W(a, b, c) {
        if (3 === a.tag) Xk(a, a, c);
        else for (; null !== b; ) {
          if (3 === b.tag) {
            Xk(b, a, c);
            break;
          } else if (1 === b.tag) {
            var d = b.stateNode;
            if ("function" === typeof b.type.getDerivedStateFromError || "function" === typeof d.componentDidCatch && (null === Ri || !Ri.has(d))) {
              a = Ji(c, a);
              a = Qi(b, a, 1);
              b = nh(b, a, 1);
              a = R();
              null !== b && (Ac(b, 1, a), Dk(b, a));
              break;
            }
          }
          b = b.return;
        }
      }
      function Ti(a, b, c) {
        var d = a.pingCache;
        null !== d && d.delete(b);
        b = R();
        a.pingedLanes |= a.suspendedLanes & c;
        Q === a && (Z & c) === c && (4 === T || 3 === T && (Z & 130023424) === Z && 500 > B() - fk ? Kk(a, 0) : rk |= c);
        Dk(a, b);
      }
      function Yk(a, b) {
        0 === b && (0 === (a.mode & 1) ? b = 1 : (b = sc, sc <<= 1, 0 === (sc & 130023424) && (sc = 4194304)));
        var c = R();
        a = ih(a, b);
        null !== a && (Ac(a, b, c), Dk(a, c));
      }
      function uj(a) {
        var b = a.memoizedState, c = 0;
        null !== b && (c = b.retryLane);
        Yk(a, c);
      }
      function bk(a, b) {
        var c = 0;
        switch (a.tag) {
          case 13:
            var d = a.stateNode;
            var e = a.memoizedState;
            null !== e && (c = e.retryLane);
            break;
          case 19:
            d = a.stateNode;
            break;
          default:
            throw Error(p(314));
        }
        null !== d && d.delete(b);
        Yk(a, c);
      }
      var Vk;
      Vk = function(a, b, c) {
        if (null !== a) if (a.memoizedProps !== b.pendingProps || Wf.current) dh = true;
        else {
          if (0 === (a.lanes & c) && 0 === (b.flags & 128)) return dh = false, yj(a, b, c);
          dh = 0 !== (a.flags & 131072) ? true : false;
        }
        else dh = false, I && 0 !== (b.flags & 1048576) && ug(b, ng, b.index);
        b.lanes = 0;
        switch (b.tag) {
          case 2:
            var d = b.type;
            ij(a, b);
            a = b.pendingProps;
            var e = Yf(b, H.current);
            ch(b, c);
            e = Nh(null, b, d, a, e, c);
            var f = Sh();
            b.flags |= 1;
            "object" === typeof e && null !== e && "function" === typeof e.render && void 0 === e.$$typeof ? (b.tag = 1, b.memoizedState = null, b.updateQueue = null, Zf(d) ? (f = true, cg(b)) : f = false, b.memoizedState = null !== e.state && void 0 !== e.state ? e.state : null, kh(b), e.updater = Ei, b.stateNode = e, e._reactInternals = b, Ii(b, d, a, c), b = jj(null, b, d, true, f, c)) : (b.tag = 0, I && f && vg(b), Xi(null, b, e, c), b = b.child);
            return b;
          case 16:
            d = b.elementType;
            a: {
              ij(a, b);
              a = b.pendingProps;
              e = d._init;
              d = e(d._payload);
              b.type = d;
              e = b.tag = Zk(d);
              a = Ci(d, a);
              switch (e) {
                case 0:
                  b = cj(null, b, d, a, c);
                  break a;
                case 1:
                  b = hj(null, b, d, a, c);
                  break a;
                case 11:
                  b = Yi(null, b, d, a, c);
                  break a;
                case 14:
                  b = $i(null, b, d, Ci(d.type, a), c);
                  break a;
              }
              throw Error(p(
                306,
                d,
                ""
              ));
            }
            return b;
          case 0:
            return d = b.type, e = b.pendingProps, e = b.elementType === d ? e : Ci(d, e), cj(a, b, d, e, c);
          case 1:
            return d = b.type, e = b.pendingProps, e = b.elementType === d ? e : Ci(d, e), hj(a, b, d, e, c);
          case 3:
            a: {
              kj(b);
              if (null === a) throw Error(p(387));
              d = b.pendingProps;
              f = b.memoizedState;
              e = f.element;
              lh(a, b);
              qh(b, d, null, c);
              var g = b.memoizedState;
              d = g.element;
              if (f.isDehydrated) if (f = { element: d, isDehydrated: false, cache: g.cache, pendingSuspenseBoundaries: g.pendingSuspenseBoundaries, transitions: g.transitions }, b.updateQueue.baseState = f, b.memoizedState = f, b.flags & 256) {
                e = Ji(Error(p(423)), b);
                b = lj(a, b, d, c, e);
                break a;
              } else if (d !== e) {
                e = Ji(Error(p(424)), b);
                b = lj(a, b, d, c, e);
                break a;
              } else for (yg = Lf(b.stateNode.containerInfo.firstChild), xg = b, I = true, zg = null, c = Vg(b, null, d, c), b.child = c; c; ) c.flags = c.flags & -3 | 4096, c = c.sibling;
              else {
                Ig();
                if (d === e) {
                  b = Zi(a, b, c);
                  break a;
                }
                Xi(a, b, d, c);
              }
              b = b.child;
            }
            return b;
          case 5:
            return Ah(b), null === a && Eg(b), d = b.type, e = b.pendingProps, f = null !== a ? a.memoizedProps : null, g = e.children, Ef(d, e) ? g = null : null !== f && Ef(d, f) && (b.flags |= 32), gj(a, b), Xi(a, b, g, c), b.child;
          case 6:
            return null === a && Eg(b), null;
          case 13:
            return oj(a, b, c);
          case 4:
            return yh(b, b.stateNode.containerInfo), d = b.pendingProps, null === a ? b.child = Ug(b, null, d, c) : Xi(a, b, d, c), b.child;
          case 11:
            return d = b.type, e = b.pendingProps, e = b.elementType === d ? e : Ci(d, e), Yi(a, b, d, e, c);
          case 7:
            return Xi(a, b, b.pendingProps, c), b.child;
          case 8:
            return Xi(a, b, b.pendingProps.children, c), b.child;
          case 12:
            return Xi(a, b, b.pendingProps.children, c), b.child;
          case 10:
            a: {
              d = b.type._context;
              e = b.pendingProps;
              f = b.memoizedProps;
              g = e.value;
              G(Wg, d._currentValue);
              d._currentValue = g;
              if (null !== f) if (He(f.value, g)) {
                if (f.children === e.children && !Wf.current) {
                  b = Zi(a, b, c);
                  break a;
                }
              } else for (f = b.child, null !== f && (f.return = b); null !== f; ) {
                var h = f.dependencies;
                if (null !== h) {
                  g = f.child;
                  for (var k = h.firstContext; null !== k; ) {
                    if (k.context === d) {
                      if (1 === f.tag) {
                        k = mh(-1, c & -c);
                        k.tag = 2;
                        var l = f.updateQueue;
                        if (null !== l) {
                          l = l.shared;
                          var m = l.pending;
                          null === m ? k.next = k : (k.next = m.next, m.next = k);
                          l.pending = k;
                        }
                      }
                      f.lanes |= c;
                      k = f.alternate;
                      null !== k && (k.lanes |= c);
                      bh(
                        f.return,
                        c,
                        b
                      );
                      h.lanes |= c;
                      break;
                    }
                    k = k.next;
                  }
                } else if (10 === f.tag) g = f.type === b.type ? null : f.child;
                else if (18 === f.tag) {
                  g = f.return;
                  if (null === g) throw Error(p(341));
                  g.lanes |= c;
                  h = g.alternate;
                  null !== h && (h.lanes |= c);
                  bh(g, c, b);
                  g = f.sibling;
                } else g = f.child;
                if (null !== g) g.return = f;
                else for (g = f; null !== g; ) {
                  if (g === b) {
                    g = null;
                    break;
                  }
                  f = g.sibling;
                  if (null !== f) {
                    f.return = g.return;
                    g = f;
                    break;
                  }
                  g = g.return;
                }
                f = g;
              }
              Xi(a, b, e.children, c);
              b = b.child;
            }
            return b;
          case 9:
            return e = b.type, d = b.pendingProps.children, ch(b, c), e = eh(e), d = d(e), b.flags |= 1, Xi(a, b, d, c), b.child;
          case 14:
            return d = b.type, e = Ci(d, b.pendingProps), e = Ci(d.type, e), $i(a, b, d, e, c);
          case 15:
            return bj(a, b, b.type, b.pendingProps, c);
          case 17:
            return d = b.type, e = b.pendingProps, e = b.elementType === d ? e : Ci(d, e), ij(a, b), b.tag = 1, Zf(d) ? (a = true, cg(b)) : a = false, ch(b, c), Gi(b, d, e), Ii(b, d, e, c), jj(null, b, d, true, a, c);
          case 19:
            return xj(a, b, c);
          case 22:
            return dj(a, b, c);
        }
        throw Error(p(156, b.tag));
      };
      function Fk(a, b) {
        return ac(a, b);
      }
      function $k(a, b, c, d) {
        this.tag = a;
        this.key = c;
        this.sibling = this.child = this.return = this.stateNode = this.type = this.elementType = null;
        this.index = 0;
        this.ref = null;
        this.pendingProps = b;
        this.dependencies = this.memoizedState = this.updateQueue = this.memoizedProps = null;
        this.mode = d;
        this.subtreeFlags = this.flags = 0;
        this.deletions = null;
        this.childLanes = this.lanes = 0;
        this.alternate = null;
      }
      function Bg(a, b, c, d) {
        return new $k(a, b, c, d);
      }
      function aj(a) {
        a = a.prototype;
        return !(!a || !a.isReactComponent);
      }
      function Zk(a) {
        if ("function" === typeof a) return aj(a) ? 1 : 0;
        if (void 0 !== a && null !== a) {
          a = a.$$typeof;
          if (a === Da) return 11;
          if (a === Ga) return 14;
        }
        return 2;
      }
      function Pg(a, b) {
        var c = a.alternate;
        null === c ? (c = Bg(a.tag, b, a.key, a.mode), c.elementType = a.elementType, c.type = a.type, c.stateNode = a.stateNode, c.alternate = a, a.alternate = c) : (c.pendingProps = b, c.type = a.type, c.flags = 0, c.subtreeFlags = 0, c.deletions = null);
        c.flags = a.flags & 14680064;
        c.childLanes = a.childLanes;
        c.lanes = a.lanes;
        c.child = a.child;
        c.memoizedProps = a.memoizedProps;
        c.memoizedState = a.memoizedState;
        c.updateQueue = a.updateQueue;
        b = a.dependencies;
        c.dependencies = null === b ? null : { lanes: b.lanes, firstContext: b.firstContext };
        c.sibling = a.sibling;
        c.index = a.index;
        c.ref = a.ref;
        return c;
      }
      function Rg(a, b, c, d, e, f) {
        var g = 2;
        d = a;
        if ("function" === typeof a) aj(a) && (g = 1);
        else if ("string" === typeof a) g = 5;
        else a: switch (a) {
          case ya:
            return Tg(c.children, e, f, b);
          case za:
            g = 8;
            e |= 8;
            break;
          case Aa:
            return a = Bg(12, c, b, e | 2), a.elementType = Aa, a.lanes = f, a;
          case Ea:
            return a = Bg(13, c, b, e), a.elementType = Ea, a.lanes = f, a;
          case Fa:
            return a = Bg(19, c, b, e), a.elementType = Fa, a.lanes = f, a;
          case Ia:
            return pj(c, e, f, b);
          default:
            if ("object" === typeof a && null !== a) switch (a.$$typeof) {
              case Ba:
                g = 10;
                break a;
              case Ca:
                g = 9;
                break a;
              case Da:
                g = 11;
                break a;
              case Ga:
                g = 14;
                break a;
              case Ha:
                g = 16;
                d = null;
                break a;
            }
            throw Error(p(130, null == a ? a : typeof a, ""));
        }
        b = Bg(g, c, b, e);
        b.elementType = a;
        b.type = d;
        b.lanes = f;
        return b;
      }
      function Tg(a, b, c, d) {
        a = Bg(7, a, d, b);
        a.lanes = c;
        return a;
      }
      function pj(a, b, c, d) {
        a = Bg(22, a, d, b);
        a.elementType = Ia;
        a.lanes = c;
        a.stateNode = { isHidden: false };
        return a;
      }
      function Qg(a, b, c) {
        a = Bg(6, a, null, b);
        a.lanes = c;
        return a;
      }
      function Sg(a, b, c) {
        b = Bg(4, null !== a.children ? a.children : [], a.key, b);
        b.lanes = c;
        b.stateNode = { containerInfo: a.containerInfo, pendingChildren: null, implementation: a.implementation };
        return b;
      }
      function al(a, b, c, d, e) {
        this.tag = b;
        this.containerInfo = a;
        this.finishedWork = this.pingCache = this.current = this.pendingChildren = null;
        this.timeoutHandle = -1;
        this.callbackNode = this.pendingContext = this.context = null;
        this.callbackPriority = 0;
        this.eventTimes = zc(0);
        this.expirationTimes = zc(-1);
        this.entangledLanes = this.finishedLanes = this.mutableReadLanes = this.expiredLanes = this.pingedLanes = this.suspendedLanes = this.pendingLanes = 0;
        this.entanglements = zc(0);
        this.identifierPrefix = d;
        this.onRecoverableError = e;
        this.mutableSourceEagerHydrationData = null;
      }
      function bl(a, b, c, d, e, f, g, h, k) {
        a = new al(a, b, c, h, k);
        1 === b ? (b = 1, true === f && (b |= 8)) : b = 0;
        f = Bg(3, null, null, b);
        a.current = f;
        f.stateNode = a;
        f.memoizedState = { element: d, isDehydrated: c, cache: null, transitions: null, pendingSuspenseBoundaries: null };
        kh(f);
        return a;
      }
      function cl(a, b, c) {
        var d = 3 < arguments.length && void 0 !== arguments[3] ? arguments[3] : null;
        return { $$typeof: wa, key: null == d ? null : "" + d, children: a, containerInfo: b, implementation: c };
      }
      function dl(a) {
        if (!a) return Vf;
        a = a._reactInternals;
        a: {
          if (Vb(a) !== a || 1 !== a.tag) throw Error(p(170));
          var b = a;
          do {
            switch (b.tag) {
              case 3:
                b = b.stateNode.context;
                break a;
              case 1:
                if (Zf(b.type)) {
                  b = b.stateNode.__reactInternalMemoizedMergedChildContext;
                  break a;
                }
            }
            b = b.return;
          } while (null !== b);
          throw Error(p(171));
        }
        if (1 === a.tag) {
          var c = a.type;
          if (Zf(c)) return bg(a, c, b);
        }
        return b;
      }
      function el(a, b, c, d, e, f, g, h, k) {
        a = bl(c, d, true, a, e, f, g, h, k);
        a.context = dl(null);
        c = a.current;
        d = R();
        e = yi(c);
        f = mh(d, e);
        f.callback = void 0 !== b && null !== b ? b : null;
        nh(c, f, e);
        a.current.lanes = e;
        Ac(a, e, d);
        Dk(a, d);
        return a;
      }
      function fl(a, b, c, d) {
        var e = b.current, f = R(), g = yi(e);
        c = dl(c);
        null === b.context ? b.context = c : b.pendingContext = c;
        b = mh(f, g);
        b.payload = { element: a };
        d = void 0 === d ? null : d;
        null !== d && (b.callback = d);
        a = nh(e, b, g);
        null !== a && (gi(a, e, g, f), oh(a, e, g));
        return g;
      }
      function gl(a) {
        a = a.current;
        if (!a.child) return null;
        switch (a.child.tag) {
          case 5:
            return a.child.stateNode;
          default:
            return a.child.stateNode;
        }
      }
      function hl(a, b) {
        a = a.memoizedState;
        if (null !== a && null !== a.dehydrated) {
          var c = a.retryLane;
          a.retryLane = 0 !== c && c < b ? c : b;
        }
      }
      function il(a, b) {
        hl(a, b);
        (a = a.alternate) && hl(a, b);
      }
      function jl() {
        return null;
      }
      var kl = "function" === typeof reportError ? reportError : function(a) {
        console.error(a);
      };
      function ll(a) {
        this._internalRoot = a;
      }
      ml.prototype.render = ll.prototype.render = function(a) {
        var b = this._internalRoot;
        if (null === b) throw Error(p(409));
        fl(a, b, null, null);
      };
      ml.prototype.unmount = ll.prototype.unmount = function() {
        var a = this._internalRoot;
        if (null !== a) {
          this._internalRoot = null;
          var b = a.containerInfo;
          Rk(function() {
            fl(null, a, null, null);
          });
          b[uf] = null;
        }
      };
      function ml(a) {
        this._internalRoot = a;
      }
      ml.prototype.unstable_scheduleHydration = function(a) {
        if (a) {
          var b = Hc();
          a = { blockedOn: null, target: a, priority: b };
          for (var c = 0; c < Qc.length && 0 !== b && b < Qc[c].priority; c++) ;
          Qc.splice(c, 0, a);
          0 === c && Vc(a);
        }
      };
      function nl(a) {
        return !(!a || 1 !== a.nodeType && 9 !== a.nodeType && 11 !== a.nodeType);
      }
      function ol(a) {
        return !(!a || 1 !== a.nodeType && 9 !== a.nodeType && 11 !== a.nodeType && (8 !== a.nodeType || " react-mount-point-unstable " !== a.nodeValue));
      }
      function pl() {
      }
      function ql(a, b, c, d, e) {
        if (e) {
          if ("function" === typeof d) {
            var f = d;
            d = function() {
              var a2 = gl(g);
              f.call(a2);
            };
          }
          var g = el(b, d, a, 0, null, false, false, "", pl);
          a._reactRootContainer = g;
          a[uf] = g.current;
          sf(8 === a.nodeType ? a.parentNode : a);
          Rk();
          return g;
        }
        for (; e = a.lastChild; ) a.removeChild(e);
        if ("function" === typeof d) {
          var h = d;
          d = function() {
            var a2 = gl(k);
            h.call(a2);
          };
        }
        var k = bl(a, 0, false, null, null, false, false, "", pl);
        a._reactRootContainer = k;
        a[uf] = k.current;
        sf(8 === a.nodeType ? a.parentNode : a);
        Rk(function() {
          fl(b, k, c, d);
        });
        return k;
      }
      function rl(a, b, c, d, e) {
        var f = c._reactRootContainer;
        if (f) {
          var g = f;
          if ("function" === typeof e) {
            var h = e;
            e = function() {
              var a2 = gl(g);
              h.call(a2);
            };
          }
          fl(b, g, a, e);
        } else g = ql(c, b, a, e, d);
        return gl(g);
      }
      Ec = function(a) {
        switch (a.tag) {
          case 3:
            var b = a.stateNode;
            if (b.current.memoizedState.isDehydrated) {
              var c = tc(b.pendingLanes);
              0 !== c && (Cc(b, c | 1), Dk(b, B()), 0 === (K & 6) && (Gj = B() + 500, jg()));
            }
            break;
          case 13:
            Rk(function() {
              var b2 = ih(a, 1);
              if (null !== b2) {
                var c2 = R();
                gi(b2, a, 1, c2);
              }
            }), il(a, 1);
        }
      };
      Fc = function(a) {
        if (13 === a.tag) {
          var b = ih(a, 134217728);
          if (null !== b) {
            var c = R();
            gi(b, a, 134217728, c);
          }
          il(a, 134217728);
        }
      };
      Gc = function(a) {
        if (13 === a.tag) {
          var b = yi(a), c = ih(a, b);
          if (null !== c) {
            var d = R();
            gi(c, a, b, d);
          }
          il(a, b);
        }
      };
      Hc = function() {
        return C;
      };
      Ic = function(a, b) {
        var c = C;
        try {
          return C = a, b();
        } finally {
          C = c;
        }
      };
      yb = function(a, b, c) {
        switch (b) {
          case "input":
            bb(a, c);
            b = c.name;
            if ("radio" === c.type && null != b) {
              for (c = a; c.parentNode; ) c = c.parentNode;
              c = c.querySelectorAll("input[name=" + JSON.stringify("" + b) + '][type="radio"]');
              for (b = 0; b < c.length; b++) {
                var d = c[b];
                if (d !== a && d.form === a.form) {
                  var e = Db(d);
                  if (!e) throw Error(p(90));
                  Wa(d);
                  bb(d, e);
                }
              }
            }
            break;
          case "textarea":
            ib(a, c);
            break;
          case "select":
            b = c.value, null != b && fb(a, !!c.multiple, b, false);
        }
      };
      Gb = Qk;
      Hb = Rk;
      var sl = { usingClientEntryPoint: false, Events: [Cb, ue, Db, Eb, Fb, Qk] };
      var tl = { findFiberByHostInstance: Wc, bundleType: 0, version: "18.3.1", rendererPackageName: "react-dom" };
      var ul = { bundleType: tl.bundleType, version: tl.version, rendererPackageName: tl.rendererPackageName, rendererConfig: tl.rendererConfig, overrideHookState: null, overrideHookStateDeletePath: null, overrideHookStateRenamePath: null, overrideProps: null, overridePropsDeletePath: null, overridePropsRenamePath: null, setErrorHandler: null, setSuspenseHandler: null, scheduleUpdate: null, currentDispatcherRef: ua.ReactCurrentDispatcher, findHostInstanceByFiber: function(a) {
        a = Zb(a);
        return null === a ? null : a.stateNode;
      }, findFiberByHostInstance: tl.findFiberByHostInstance || jl, findHostInstancesForRefresh: null, scheduleRefresh: null, scheduleRoot: null, setRefreshHandler: null, getCurrentFiber: null, reconcilerVersion: "18.3.1-next-f1338f8080-20240426" };
      if ("undefined" !== typeof __REACT_DEVTOOLS_GLOBAL_HOOK__) {
        vl = __REACT_DEVTOOLS_GLOBAL_HOOK__;
        if (!vl.isDisabled && vl.supportsFiber) try {
          kc = vl.inject(ul), lc = vl;
        } catch (a) {
        }
      }
      var vl;
      exports.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED = sl;
      exports.createPortal = function(a, b) {
        var c = 2 < arguments.length && void 0 !== arguments[2] ? arguments[2] : null;
        if (!nl(b)) throw Error(p(200));
        return cl(a, b, null, c);
      };
      exports.createRoot = function(a, b) {
        if (!nl(a)) throw Error(p(299));
        var c = false, d = "", e = kl;
        null !== b && void 0 !== b && (true === b.unstable_strictMode && (c = true), void 0 !== b.identifierPrefix && (d = b.identifierPrefix), void 0 !== b.onRecoverableError && (e = b.onRecoverableError));
        b = bl(a, 1, false, null, null, c, false, d, e);
        a[uf] = b.current;
        sf(8 === a.nodeType ? a.parentNode : a);
        return new ll(b);
      };
      exports.findDOMNode = function(a) {
        if (null == a) return null;
        if (1 === a.nodeType) return a;
        var b = a._reactInternals;
        if (void 0 === b) {
          if ("function" === typeof a.render) throw Error(p(188));
          a = Object.keys(a).join(",");
          throw Error(p(268, a));
        }
        a = Zb(b);
        a = null === a ? null : a.stateNode;
        return a;
      };
      exports.flushSync = function(a) {
        return Rk(a);
      };
      exports.hydrate = function(a, b, c) {
        if (!ol(b)) throw Error(p(200));
        return rl(null, a, b, true, c);
      };
      exports.hydrateRoot = function(a, b, c) {
        if (!nl(a)) throw Error(p(405));
        var d = null != c && c.hydratedSources || null, e = false, f = "", g = kl;
        null !== c && void 0 !== c && (true === c.unstable_strictMode && (e = true), void 0 !== c.identifierPrefix && (f = c.identifierPrefix), void 0 !== c.onRecoverableError && (g = c.onRecoverableError));
        b = el(b, null, a, 1, null != c ? c : null, e, false, f, g);
        a[uf] = b.current;
        sf(a);
        if (d) for (a = 0; a < d.length; a++) c = d[a], e = c._getVersion, e = e(c._source), null == b.mutableSourceEagerHydrationData ? b.mutableSourceEagerHydrationData = [c, e] : b.mutableSourceEagerHydrationData.push(
          c,
          e
        );
        return new ml(b);
      };
      exports.render = function(a, b, c) {
        if (!ol(b)) throw Error(p(200));
        return rl(null, a, b, false, c);
      };
      exports.unmountComponentAtNode = function(a) {
        if (!ol(a)) throw Error(p(40));
        return a._reactRootContainer ? (Rk(function() {
          rl(null, null, a, false, function() {
            a._reactRootContainer = null;
            a[uf] = null;
          });
        }), true) : false;
      };
      exports.unstable_batchedUpdates = Qk;
      exports.unstable_renderSubtreeIntoContainer = function(a, b, c, d) {
        if (!ol(c)) throw Error(p(200));
        if (null == a || void 0 === a._reactInternals) throw Error(p(38));
        return rl(a, b, c, false, d);
      };
      exports.version = "18.3.1-next-f1338f8080-20240426";
    }
  });

  // node_modules/.pnpm/react-dom@18.3.1_react@18.3.1/node_modules/react-dom/index.js
  var require_react_dom = __commonJS({
    "node_modules/.pnpm/react-dom@18.3.1_react@18.3.1/node_modules/react-dom/index.js"(exports, module) {
      "use strict";
      init_define_import_meta_env();
      function checkDCE() {
        if (typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ === "undefined" || typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE !== "function") {
          return;
        }
        if (false) {
          throw new Error("^_^");
        }
        try {
          __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE(checkDCE);
        } catch (err) {
          console.error(err);
        }
      }
      if (true) {
        checkDCE();
        module.exports = require_react_dom_production_min();
      } else {
        module.exports = null;
      }
    }
  });

  // node_modules/.pnpm/react-dom@18.3.1_react@18.3.1/node_modules/react-dom/client.js
  var require_client = __commonJS({
    "node_modules/.pnpm/react-dom@18.3.1_react@18.3.1/node_modules/react-dom/client.js"(exports) {
      "use strict";
      init_define_import_meta_env();
      var m = require_react_dom();
      if (true) {
        exports.createRoot = m.createRoot;
        exports.hydrateRoot = m.hydrateRoot;
      } else {
        i = m.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
        exports.createRoot = function(c, o) {
          i.usingClientEntryPoint = true;
          try {
            return m.createRoot(c, o);
          } finally {
            i.usingClientEntryPoint = false;
          }
        };
        exports.hydrateRoot = function(c, h, o) {
          i.usingClientEntryPoint = true;
          try {
            return m.hydrateRoot(c, h, o);
          } finally {
            i.usingClientEntryPoint = false;
          }
        };
      }
      var i;
    }
  });

  // node_modules/.pnpm/react@18.3.1/node_modules/react/cjs/react-jsx-runtime.production.min.js
  var require_react_jsx_runtime_production_min = __commonJS({
    "node_modules/.pnpm/react@18.3.1/node_modules/react/cjs/react-jsx-runtime.production.min.js"(exports) {
      "use strict";
      init_define_import_meta_env();
      var f = require_react();
      var k = /* @__PURE__ */ Symbol.for("react.element");
      var l = /* @__PURE__ */ Symbol.for("react.fragment");
      var m = Object.prototype.hasOwnProperty;
      var n = f.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED.ReactCurrentOwner;
      var p = { key: true, ref: true, __self: true, __source: true };
      function q(c, a, g) {
        var b, d = {}, e = null, h = null;
        void 0 !== g && (e = "" + g);
        void 0 !== a.key && (e = "" + a.key);
        void 0 !== a.ref && (h = a.ref);
        for (b in a) m.call(a, b) && !p.hasOwnProperty(b) && (d[b] = a[b]);
        if (c && c.defaultProps) for (b in a = c.defaultProps, a) void 0 === d[b] && (d[b] = a[b]);
        return { $$typeof: k, type: c, key: e, ref: h, props: d, _owner: n.current };
      }
      exports.Fragment = l;
      exports.jsx = q;
      exports.jsxs = q;
    }
  });

  // node_modules/.pnpm/react@18.3.1/node_modules/react/jsx-runtime.js
  var require_jsx_runtime = __commonJS({
    "node_modules/.pnpm/react@18.3.1/node_modules/react/jsx-runtime.js"(exports, module) {
      "use strict";
      init_define_import_meta_env();
      if (true) {
        module.exports = require_react_jsx_runtime_production_min();
      } else {
        module.exports = null;
      }
    }
  });

  // integrations/muse-cut/card/main.tsx
  var main_exports = {};
  __export(main_exports, {
    mount: () => mount
  });
  init_define_import_meta_env();
  var import_client = __toESM(require_client(), 1);

  // integrations/muse-cut/card/Card.tsx
  init_define_import_meta_env();
  var import_react3 = __toESM(require_react());

  // third_party/openchatcut-card/src/editor/store.ts
  init_define_import_meta_env();
  var import_react = __toESM(require_react());

  // third_party/openchatcut-card/src/editor/types.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/aspectTypes.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/clipTypes.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/designTypes.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/markerTypes.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/mediaTypes.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/multicamTypes.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/projectTypes.ts
  init_define_import_meta_env();
  function activeTimeline(doc) {
    return doc.timelines.find((t) => t.id === doc.activeTimelineId) ?? doc.timelines[0];
  }
  function activeEditorState(doc) {
    return { ...activeTimeline(doc), assets: doc.assets };
  }

  // third_party/openchatcut-card/src/editor/timelineTypes.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/trackTypes.ts
  init_define_import_meta_env();
  var TRACK_ORDER = ["V2", "V1", "A1", "A2"];

  // third_party/openchatcut-card/src/editor/timelineTypes.ts
  var DEFAULT_WATERMARK = { enabled: false, text: "", position: "br", opacity: 0.7 };
  function timelineTrackIds(s) {
    const ids = s.trackOrder ? [...s.trackOrder] : [...TRACK_ORDER];
    for (const id of Object.keys(s.tracks ?? {})) if (!ids.includes(id)) ids.push(id);
    for (const item of s.items) if (!ids.includes(item.track)) ids.push(item.track);
    return ids;
  }
  function trackKind(s, id) {
    const prefix = id.toUpperCase()[0];
    return s.tracks?.[id]?.kind ?? (prefix === "A" ? "audio" : prefix === "C" ? "caption" : "video");
  }
  function trackAlias(s, id) {
    const ids = timelineTrackIds(s);
    const kind = trackKind(s, id);
    const same = ids.filter((candidate) => trackKind(s, candidate) === kind);
    const index = same.indexOf(id);
    if (index < 0) return id;
    if (kind === "video") return `V${same.length - index}`;
    return `${kind === "caption" ? "C" : "A"}${index + 1}`;
  }
  function resolveTrackId(s, ref, kind) {
    const value = String(ref ?? "").trim();
    const ids = timelineTrackIds(s).filter((id) => !kind || trackKind(s, id) === kind);
    if (ids.includes(value)) return value;
    const upper = value.toUpperCase();
    return ids.find((id) => trackAlias(s, id) === upper) ?? null;
  }
  function selectedIdsOf(s) {
    if (s.selectedIds && s.selectedIds.length) return s.selectedIds;
    return s.selectedId ? [s.selectedId] : [];
  }
  function defaultTrackId(s, kind) {
    const alias = kind === "video" ? "V1" : kind === "caption" ? "C1" : "A1";
    return resolveTrackId(s, alias, kind) ?? timelineTrackIds(s).find((id) => trackKind(s, id) === kind) ?? null;
  }
  function captionsOnTrack(s, id) {
    const own = s.tracks?.[id]?.captions;
    if (own !== void 0) return own;
    return id === defaultTrackId(s, "caption") ? s.captions ?? null : null;
  }
  function captionTrackEntries(s) {
    return timelineTrackIds(s).filter((id) => trackKind(s, id) === "caption").map((id) => ({ id, captions: captionsOnTrack(s, id) }));
  }
  function trackEnd(s, track) {
    return s.items.filter((it) => it.track === track).reduce((m, it) => Math.max(m, it.startFrame + it.durationInFrames), 0);
  }

  // third_party/openchatcut-card/src/editor/transitionTypes.ts
  init_define_import_meta_env();
  var AUDIO_TRANSITION_TYPES = /* @__PURE__ */ new Set([
    "audio-cross-fade"
  ]);
  function isAudioTransition(type) {
    return AUDIO_TRANSITION_TYPES.has(type);
  }

  // third_party/openchatcut-card/src/editor/reduce.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/reducerActions.ts
  init_define_import_meta_env();
  var TRANSITION_RECONCILING_ACTIONS = /* @__PURE__ */ new Set([
    "add",
    "move",
    "retime",
    "slip",
    "setSpeed",
    "replaceMedia",
    "relinkTimelineItem",
    "duplicate",
    "remove",
    "split",
    "clear",
    "track.tighten",
    "toggleWord",
    "deleteWords",
    "cleanScript",
    "setGapCap",
    "setTranscriptPlayOrder",
    "reorderTrackItems",
    "clearEdits",
    "addTransition",
    "setTransition",
    "setFullState"
  ]);
  var MUTATING = /* @__PURE__ */ new Set([
    "add",
    "updateProps",
    "relinkTimelineItem",
    "move",
    "retime",
    "slip",
    "setVolume",
    "setFade",
    "setTransform",
    "setFilters",
    "setZoom",
    "setEffects",
    "setSpeed",
    "replaceMedia",
    "reframeKeyframe",
    "removeReframeKeyframe",
    "setKeyframe",
    "removeKeyframe",
    "clearKeyframes",
    "addTransition",
    "setTransition",
    "removeTransition",
    "addMarker",
    "updateMarker",
    "removeMarker",
    "duplicate",
    "remove",
    "split",
    "clear",
    "addAsset",
    "setCanvas",
    "toggleTrack",
    "track.create",
    "track.update",
    "track.delete",
    "track.tighten",
    "setCaptions",
    "updateCaptions",
    "setCaptionsHidden",
    "updateWatermark",
    "setItemTranscript",
    "setItemVariants",
    "toggleWord",
    "deleteWords",
    "cleanScript",
    "setGapCap",
    "setTranscriptPlayOrder",
    "reorderTrackItems",
    "clearEdits",
    "fixTranscriptWord",
    "renameSpeaker",
    "setItemDenoise",
    "setFullState",
    // project-level (tl.switch is navigation → deliberately NOT here, so it makes no history step)
    "tl.create",
    "tl.duplicate",
    "tl.delete",
    "tl.rename",
    "tl.retarget",
    "tl.setHidden",
    "tl.setDoc",
    "pool.createFolder",
    "pool.renameFolder",
    "pool.deleteFolder",
    "pool.moveAssets",
    "pool.updateAsset",
    "pool.setTranscription",
    "pool.relinkAsset",
    "pool.canonicalizeAsset",
    "pool.removeAsset",
    "design.set",
    "design.patch",
    "setBackgroundFill"
  ]);

  // third_party/openchatcut-card/src/editor/reducerTimelineHelpers.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/sourceLimit.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/transcript/types.ts
  init_define_import_meta_env();
  function hasOperationalTranscript(item) {
    return !!item && item.transcriptStale !== true && Array.isArray(item.transcript) && item.transcript.length > 0;
  }
  function msToFrame(ms, fps) {
    return Math.round(ms / 1e3 * fps);
  }

  // third_party/openchatcut-card/src/editor/sourceLimit.ts
  function timelineFramesToSourceFrames(item, frames2) {
    return frames2 * Math.max(0.01, item.playbackRate ?? 1);
  }
  function sourceFramesToTimelineFrames(item, frames2) {
    return frames2 / Math.max(0.01, item.playbackRate ?? 1);
  }
  function sourceFrameAt(item, localFrame) {
    return Math.max(0, (item.srcInFrame ?? 0) + timelineFramesToSourceFrames(item, localFrame));
  }
  function sourceWindowForTimelineRange(item, localStartFrame, durationInFrames) {
    const startFrame = sourceFrameAt(item, localStartFrame);
    const endFrame = sourceFrameAt(item, localStartFrame + Math.max(0, durationInFrames));
    return { startFrame, endFrame: Math.max(startFrame, endFrame) };
  }
  function remainingSourceFrames(item, srcInFrame, assets) {
    if (item.kind !== "video" && item.kind !== "audio") return null;
    if (item.kind === "audio" && hasOperationalTranscript(item)) return null;
    if (!item.src || !assets?.length) return null;
    const sourceAsset = item.sourceAssetId ? assets.find((asset) => asset.id === item.sourceAssetId) : assets.find((asset) => asset.src === item.src);
    const total = sourceAsset?.durationInFrames ?? 0;
    if (!(total > 0)) return null;
    return Math.max(1, Math.floor(sourceFramesToTimelineFrames(item, total - Math.max(0, srcInFrame))));
  }

  // third_party/openchatcut-card/src/transcript/edit.ts
  init_define_import_meta_env();
  function itemEditOpts(it) {
    return {
      maxGapFrames: it.silenceFrames,
      gapCapsMs: it.gapCapsMs,
      playOrder: it.transcriptPlayOrder,
      cutPadFrames: it.cutPadFrames
    };
  }
  function gapCapFrames(opts, nextWordIdx, fps) {
    const key = String(nextWordIdx);
    if (opts.gapCapsMs && Object.prototype.hasOwnProperty.call(opts.gapCapsMs, key)) {
      const ms = opts.gapCapsMs[key];
      return Math.max(0, Math.round(ms / 1e3 * fps));
    }
    if (opts.maxGapFrames != null) return opts.maxGapFrames;
    return null;
  }
  function keptSegments(words, deleted, fps, offsetFrames, opts = {}) {
    const seq = (opts.playOrder?.length ? opts.playOrder : words.map((_, i) => i)).filter((i) => i >= 0 && i < words.length && !deleted.has(i));
    const half = Math.max(0, Math.floor((opts.cutPadFrames ?? 0) / 2));
    const segs = [];
    let pos = offsetFrames;
    let si = 0;
    while (si < seq.length) {
      const wi = seq[si];
      let srcStart = msToFrame(words[wi].start, fps);
      let srcEnd = msToFrame(words[wi].end, fps);
      let sj = si;
      let curWi = wi;
      let capped = false;
      while (sj + 1 < seq.length) {
        const nextWi = seq[sj + 1];
        if (nextWi !== curWi + 1) break;
        const nextStart = msToFrame(words[nextWi].start, fps);
        const gap = nextStart - srcEnd;
        if (gap < 0) break;
        const cap = gapCapFrames(opts, nextWi, fps);
        if (cap != null && gap > cap) {
          srcEnd += cap;
          capped = true;
          break;
        }
        srcEnd = msToFrame(words[nextWi].end, fps);
        curWi = nextWi;
        sj += 1;
      }
      if (half > 0) {
        if (wi > 0 && (si === 0 ? true : seq[si - 1] !== wi - 1)) {
          const silence = srcStart - msToFrame(words[wi - 1].end, fps);
          srcStart = Math.max(0, srcStart - Math.max(0, Math.min(silence, half)));
        }
        if (!capped && curWi + 1 < words.length && seq[sj + 1] !== curWi + 1) {
          const silence = msToFrame(words[curWi + 1].start, fps) - srcEnd;
          srcEnd += Math.max(0, Math.min(silence, half));
        }
      }
      const durFrames = Math.max(1, srcEnd - srcStart);
      segs.push({ srcStartFrame: srcStart, srcEndFrame: srcEnd, fromFrame: pos, durFrames });
      pos += durFrames;
      si = sj + 1;
    }
    return opts.window ? windowSegments(segs, offsetFrames, opts.window) : segs;
  }
  function windowSegments(segs, offsetFrames, window2) {
    const w0 = Math.max(0, window2.startFrame);
    const w1 = w0 + Math.max(0, window2.durFrames);
    const out = [];
    let pos = offsetFrames;
    for (const seg of segs) {
      const local0 = seg.fromFrame - offsetFrames;
      const local1 = local0 + seg.durFrames;
      const a = Math.max(local0, w0);
      const b = Math.min(local1, w1);
      if (b <= a) continue;
      const headCut = a - local0;
      const tailCut = local1 - b;
      out.push({
        srcStartFrame: seg.srcStartFrame + headCut,
        srcEndFrame: seg.srcEndFrame - tailCut,
        fromFrame: pos,
        durFrames: b - a
      });
      pos += b - a;
    }
    return out;
  }
  function editedStreamFrames(words, deleted, fps, opts = {}) {
    return keptSegments(words, deleted, fps, 0, opts).reduce((s, seg) => s + seg.durFrames, 0);
  }
  function editedFrames(words, deleted, fps, opts = {}) {
    return Math.max(1, editedStreamFrames(words, deleted, fps, opts));
  }
  function sourceSplitIndex(words, deleted, fps, cutFrames, opts) {
    const segs = keptSegments(words, deleted, fps, 0, opts);
    if (!segs.length) return 0;
    const seg = segs.find((s) => cutFrames >= s.fromFrame && cutFrames < s.fromFrame + s.durFrames);
    const boundarySrc = seg ? seg.srcStartFrame + (cutFrames - seg.fromFrame) : cutFrames < segs[0].fromFrame ? segs[0].srcStartFrame : segs[segs.length - 1].srcEndFrame;
    for (let i = 0; i < words.length; i++) {
      if (msToFrame(words[i].start, fps) >= boundarySrc) return i;
    }
    return words.length;
  }
  function splitClipTranscript(clip, fps, cutFrames) {
    const words = clip.transcript;
    if (!words?.length) return null;
    const deleted = new Set(clip.deletedWordIdx ?? []);
    const k = sourceSplitIndex(words, deleted, fps, cutFrames, { maxGapFrames: clip.silenceFrames, gapCapsMs: clip.gapCapsMs });
    const del = clip.deletedWordIdx ?? [];
    const leftCaps = {};
    const rightCaps = {};
    for (const [key, ms] of Object.entries(clip.gapCapsMs ?? {})) {
      const j = Number(key);
      if (!Number.isFinite(j)) continue;
      if (j < k) leftCaps[key] = ms;
      else if (j > k) rightCaps[String(j - k)] = ms;
    }
    const pickVariants = (keep, rebase) => (clip.variants ?? []).map((v) => ({ ...v, words: v.words.filter((w) => keep(w.i)).map((w) => ({ ...w, i: rebase(w.i) })) })).filter((v) => v.words.length > 0);
    const undefIfEmptyRec = (o) => Object.keys(o).length ? o : void 0;
    const undefIfEmptyArr = (a) => a.length ? a : void 0;
    return {
      k,
      left: {
        transcript: words.slice(0, k),
        deletedWordIdx: del.filter((i) => i < k),
        variants: undefIfEmptyArr(pickVariants((i) => i < k, (i) => i)),
        gapCapsMs: undefIfEmptyRec(leftCaps),
        silenceFrames: clip.silenceFrames
      },
      right: {
        transcript: words.slice(k),
        deletedWordIdx: del.filter((i) => i >= k).map((i) => i - k),
        variants: undefIfEmptyArr(pickVariants((i) => i >= k, (i) => i - k)),
        gapCapsMs: undefIfEmptyRec(rightCaps),
        silenceFrames: clip.silenceFrames
      }
    };
  }
  var FILLER = /* @__PURE__ */ new Set(["um", "umm", "uh", "uhh", "uhm", "er", "erm", "ah", "hmm", "mmm", "\u55EF", "\u5443", "\u554A", "\u5514", "\u989D"]);
  function isFiller(text) {
    const t = text.toLowerCase().replace(/[^a-z一-鿿]/g, "");
    return t.length > 0 && FILLER.has(t);
  }
  function fillerIndices(words) {
    const idxs = [];
    for (let i = 0; i < words.length; i++) if (isFiller(words[i].text)) idxs.push(i);
    return idxs;
  }

  // third_party/openchatcut-card/src/editor/reducerTimelineHelpers.ts
  var TRACK_KIND_ORDER = ["caption", "video", "audio"];
  function placeTrack(s, track, kind, order) {
    const groups = Object.fromEntries(TRACK_KIND_ORDER.map((entry) => [
      entry,
      timelineTrackIds(s).filter((id) => id !== track && trackKind(s, id) === entry)
    ]));
    const lane = groups[kind];
    const sourceOrder = Math.max(0, Math.min(order ?? lane.length, lane.length));
    lane.splice(kind === "video" ? lane.length - sourceOrder : sourceOrder, 0, track);
    return TRACK_KIND_ORDER.flatMap((entry) => groups[entry]);
  }
  function withTrackCaptions(s, captions, track) {
    const target = track ?? defaultTrackId(s, "caption");
    if (!target) return { ...s, captions };
    const current = s.tracks?.[target] ?? { kind: "caption" };
    const next = { ...s, tracks: { ...s.tracks, [target]: { ...current, captions } } };
    return target === defaultTrackId(s, "caption") ? { ...next, captions } : next;
  }
  var EMPTY_CURVE = { version: 1, timebase: "effect-frame", coordinateSpace: "composition-normalized", keyframes: [] };
  var lockedItem = (s, id) => s.items.some((it) => it.id === id && s.tracks?.[it.track]?.locked);
  function isRelinkableMediaKind(kind) {
    return kind === "video" || kind === "image" || kind === "audio" || kind === "motion-graphic" || kind === "gif" || kind === "svg";
  }
  function relinkTiming(item, replacementDurationInFrames, replacementKind) {
    if (replacementDurationInFrames === void 0) {
      return { durationInFrames: item.durationInFrames, srcInFrame: item.srcInFrame };
    }
    if (!Number.isFinite(replacementDurationInFrames) || replacementDurationInFrames < 1) return null;
    if (replacementKind !== "video" && replacementKind !== "audio") {
      return { durationInFrames: item.durationInFrames, srcInFrame: item.srcInFrame };
    }
    const sourceDuration = Math.max(1, Math.floor(replacementDurationInFrames));
    const sourceStart = Math.max(0, item.srcInFrame ?? 0);
    const authoredSourceLength = timelineFramesToSourceFrames(item, item.durationInFrames);
    if (sourceStart + authoredSourceLength <= sourceDuration) {
      return { durationInFrames: item.durationInFrames, srcInFrame: item.srcInFrame };
    }
    if (authoredSourceLength <= sourceDuration) {
      const srcInFrame = Math.max(0, Math.floor(sourceDuration - authoredSourceLength));
      return {
        durationInFrames: item.durationInFrames,
        srcInFrame: item.srcInFrame === void 0 && srcInFrame === 0 ? void 0 : srcInFrame
      };
    }
    return {
      durationInFrames: Math.min(
        item.durationInFrames,
        Math.max(1, Math.floor(sourceFramesToTimelineFrames(item, sourceDuration)))
      ),
      srcInFrame: item.srcInFrame === void 0 ? void 0 : 0
    };
  }
  function editedDuration(it, deleted, fps) {
    if (!hasOperationalTranscript(it)) return it.durationInFrames;
    const trim = it.kind === "audio" ? it.srcInFrame ?? 0 : 0;
    return Math.max(1, editedFrames(it.transcript, deleted, fps, itemEditOpts(it)) - trim);
  }
  function contiguousFollowers(items, track, fromFrame) {
    const later = items.filter((it) => it.track === track && it.startFrame >= fromFrame).toSorted((x, y) => x.startFrame - y.startFrame);
    const ids = /* @__PURE__ */ new Set();
    let chainEnd = fromFrame;
    for (const it of later) {
      if (it.startFrame > chainEnd) break;
      ids.add(it.id);
      chainEnd = Math.max(chainEnd, it.startFrame + it.durationInFrames);
    }
    return ids;
  }
  function retimePatchForItem(s, target, action) {
    let srcInFrame = action.srcInFrame === void 0 ? target.srcInFrame : Math.max(0, action.srcInFrame);
    let durationInFrames = Math.max(1, action.durationInFrames ?? target.durationInFrames);
    if (target.kind === "audio" && hasOperationalTranscript(target)) {
      const total = editedFrames(
        target.transcript,
        new Set(target.deletedWordIdx ?? []),
        s.fps,
        itemEditOpts(target)
      );
      srcInFrame = Math.min(srcInFrame ?? 0, Math.max(0, total - 1));
      durationInFrames = Math.min(durationInFrames, Math.max(1, total - srcInFrame));
    }
    const sourceLimit = remainingSourceFrames(target, srcInFrame ?? 0, s.assets);
    if (sourceLimit !== null) durationInFrames = Math.min(durationInFrames, sourceLimit);
    return {
      startFrame: Math.max(0, action.startFrame ?? target.startFrame),
      durationInFrames,
      srcInFrame
    };
  }

  // third_party/openchatcut-card/src/editor/reducerOverwrite.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/clipFit.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/keyframes.ts
  init_define_import_meta_env();
  var NAMED_BEZIER = {
    easeIn: [0.42, 0, 1, 1],
    easeOut: [0, 0, 0.58, 1],
    easeInOut: [0.42, 0, 0.58, 1]
  };
  var bezierOf = (e) => {
    if (!e || e === "linear") return null;
    if (Array.isArray(e)) return e;
    return NAMED_BEZIER[e] ?? null;
  };
  var bez = (c1, c2, t) => {
    const u = 1 - t;
    return 3 * u * u * t * c1 + 3 * u * t * t * c2 + t * t * t;
  };
  var bezSlope = (c1, c2, t) => {
    const u = 1 - t;
    return 3 * u * u * c1 + 6 * u * t * (c2 - c1) + 3 * t * t * (1 - c2);
  };
  function solveBezierT(x, x1, x2) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const err = bez(x1, x2, t) - x;
      if (Math.abs(err) < 1e-9) return t;
      const slope = bezSlope(x1, x2, t);
      if (Math.abs(slope) < 1e-6) break;
      t = Math.min(1, Math.max(0, t - err / slope));
    }
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 40; i++) {
      t = (lo + hi) / 2;
      if (bez(x1, x2, t) < x) lo = t;
      else hi = t;
    }
    return t;
  }
  function upsertKeyframe(kfs, frame, value, easing) {
    const rest = (kfs ?? []).filter((k) => k.frame !== frame);
    return [...rest, { frame, value, ...easing && easing !== "linear" ? { easing } : {} }].sort((a, b) => a.frame - b.frame);
  }
  var lerpPt = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  function subdivideEasing(easing, p) {
    const cp = bezierOf(easing);
    if (!cp) return { my: Math.max(0, Math.min(1, p)) };
    const t = solveBezierT(p, cp[0], cp[2]);
    const p1 = [cp[0], cp[1]];
    const p2 = [cp[2], cp[3]];
    const q1 = lerpPt([0, 0], p1, t);
    const q2 = lerpPt(p1, p2, t);
    const q3 = lerpPt(p2, [1, 1], t);
    const r1 = lerpPt(q1, q2, t);
    const r2 = lerpPt(q2, q3, t);
    const [mx, my] = lerpPt(r1, r2, t);
    if (mx <= 1e-6 || mx >= 1 - 1e-6) return { my };
    const left = my <= 1e-6 ? void 0 : [q1[0] / mx, q1[1] / my, r1[0] / mx, r1[1] / my];
    const right = 1 - my <= 1e-6 ? void 0 : [(r2[0] - mx) / (1 - mx), (r2[1] - my) / (1 - my), (q3[0] - mx) / (1 - mx), (q3[1] - my) / (1 - my)];
    return { my, left, right };
  }
  function splitKeyframes(kfs, cutFrame) {
    if (!kfs.length) return [[], []];
    const left = kfs.filter((k) => k.frame < cutFrame).map((k) => ({ ...k }));
    const right = kfs.filter((k) => k.frame >= cutFrame).map((k) => ({ ...k, frame: k.frame - cutFrame }));
    const a = left[left.length - 1];
    const b = right[0];
    if (a && b) {
      if (b.frame === 0) {
        left.push({ frame: cutFrame, value: b.value });
      } else {
        const { my, left: le, right: re } = subdivideEasing(a.easing, (cutFrame - a.frame) / (b.frame + cutFrame - a.frame));
        const boundary = a.value + my * (b.value - a.value);
        left[left.length - 1] = { frame: a.frame, value: a.value, ...le ? { easing: le } : {} };
        left.push({ frame: cutFrame, value: boundary });
        right.unshift({ frame: 0, value: boundary, ...re ? { easing: re } : {} });
      }
    } else if (a && !b) {
      right.push({ frame: 0, value: a.value });
    } else if (!a && b) {
      left.push({ frame: 0, value: kfs[0].value });
    }
    return [left, right];
  }
  function splitItemKeyframes(ik, cutFrame) {
    const l = {};
    const r = {};
    for (const [prop, kfs] of Object.entries(ik)) {
      if (!kfs?.length) continue;
      const [lk, rk] = splitKeyframes(kfs, cutFrame);
      if (lk.length) l[prop] = lk;
      if (rk.length) r[prop] = rk;
    }
    return [Object.keys(l).length ? l : void 0, Object.keys(r).length ? r : void 0];
  }
  function scaleKeyframes(kfs, factor) {
    if (!Number.isFinite(factor) || factor <= 0) return kfs.map((k) => ({ ...k }));
    const out = [];
    for (const k of kfs) {
      const frame = Math.round(k.frame * factor);
      if (out.length && out[out.length - 1].frame === frame) out[out.length - 1] = { ...k, frame };
      else out.push({ ...k, frame });
    }
    return out;
  }
  function scaleItemKeyframes(ik, factor) {
    if (!ik || factor === 1) return ik;
    const out = {};
    for (const [prop, kfs] of Object.entries(ik)) {
      if (kfs?.length) out[prop] = scaleKeyframes(kfs, factor);
    }
    return Object.keys(out).length ? out : void 0;
  }

  // third_party/openchatcut-card/src/editor/clipFit.ts
  function capFade(value, room) {
    if (value === void 0) return void 0;
    return Math.max(0, Math.min(value, Math.max(0, room)));
  }
  function truncateKeyframes(kfs, last) {
    const tail = kfs[kfs.length - 1];
    if (!tail || tail.frame <= last) return kfs;
    return splitKeyframes(kfs, Math.max(0, last))[0];
  }
  function fitKeyframes(ik, last) {
    if (!ik) return ik;
    let changed = false;
    const out = {};
    for (const [prop, kfs] of Object.entries(ik)) {
      if (!kfs?.length) continue;
      const next = truncateKeyframes(kfs, last);
      if (next !== kfs) changed = true;
      out[prop] = next;
    }
    if (!changed) return ik;
    return Object.keys(out).length ? out : void 0;
  }
  function fitItemToDuration(item) {
    const duration = Math.max(1, item.durationInFrames);
    const fadeInFrames = capFade(item.fadeInFrames, duration);
    const fadeOutFrames = capFade(item.fadeOutFrames, duration - (fadeInFrames ?? 0));
    const keyframes = fitKeyframes(item.keyframes, duration - 1);
    if (fadeInFrames === item.fadeInFrames && fadeOutFrames === item.fadeOutFrames && keyframes === item.keyframes) {
      return item;
    }
    return { ...item, fadeInFrames, fadeOutFrames, keyframes };
  }
  function fitTimelineItems(timeline) {
    let changed = false;
    const items = timeline.items.map((it) => {
      const next = fitItemToDuration(it);
      if (next !== it) changed = true;
      return next;
    });
    return changed ? { ...timeline, items } : timeline;
  }

  // third_party/openchatcut-card/src/editor/linkGroups.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/captions/reconcileSources.ts
  init_define_import_meta_env();
  function mapTimelineCaptions(state, map) {
    const captions = map(state.captions);
    let tracks = state.tracks;
    if (state.tracks) {
      let changed = false;
      const nextTracks = { ...state.tracks };
      for (const [trackId, track] of Object.entries(state.tracks)) {
        if (!track?.captions) continue;
        const nextCaptions = map(track.captions);
        if (nextCaptions === track.captions) continue;
        nextTracks[trackId] = { ...track, captions: nextCaptions };
        changed = true;
      }
      if (changed) tracks = nextTracks;
    }
    return captions === state.captions && tracks === state.tracks ? state : { ...state, captions, tracks };
  }
  function reconcileCaptions(captions, liveItemIds) {
    if (!captions) return captions;
    let next = captions;
    if (next.sourceItemId && !liveItemIds.has(next.sourceItemId)) {
      next = { ...next, sourceItemId: void 0 };
    }
    if (Array.isArray(next.sources)) {
      const sources = next.sources.filter((id) => liveItemIds.has(id));
      if (sources.length !== next.sources.length) {
        next = { ...next, sources: sources.length ? sources : void 0 };
      }
    }
    if (Array.isArray(next.sourceEntries)) {
      const sourceEntries = next.sourceEntries.filter((entry) => entry.itemId.startsWith("manual:") || liveItemIds.has(entry.itemId));
      if (sourceEntries.length !== next.sourceEntries.length) {
        next = { ...next, sourceEntries: sourceEntries.length ? sourceEntries : void 0 };
      }
    }
    return next;
  }
  function reconcileTimelineCaptionReferences(state) {
    const liveItemIds = new Set(state.items.map((item) => item.id));
    return mapTimelineCaptions(state, (captions) => reconcileCaptions(captions, liveItemIds));
  }
  function splitCaptions(captions, originalId, rightId) {
    if (!captions || captions.sourceMode === "timeline") return captions;
    let sources = captions.sources;
    if (sources?.includes(originalId)) {
      sources = sources.flatMap((id) => id === originalId ? [id, rightId] : [id]);
    } else if (captions.sourceItemId === originalId && !captions.sourceEntries?.length) {
      sources = [originalId, rightId];
    }
    let perSource = captions.perSource;
    let sourceEntries = captions.sourceEntries;
    if (sourceEntries?.some((entry) => entry.itemId === originalId && !entry.words)) {
      sourceEntries = sourceEntries.flatMap((entry) => {
        if (entry.itemId !== originalId || entry.words) return [entry];
        const splitId = `${entry.id}:split:${rightId}`;
        if (captions.perSource?.[entry.id]) {
          perSource = { ...perSource, [splitId]: { ...captions.perSource[entry.id] } };
        }
        return [entry, { ...entry, id: splitId, itemId: rightId }];
      });
    }
    if (sources === captions.sources && sourceEntries === captions.sourceEntries) return captions;
    return { ...captions, sources, sourceEntries, perSource };
  }
  function remapSplitTimelineCaptionReferences(state, originalId, rightId) {
    return mapTimelineCaptions(state, (captions) => splitCaptions(captions, originalId, rightId));
  }

  // third_party/openchatcut-card/src/editor/trackCollision.ts
  init_define_import_meta_env();
  function overlaps(left, right) {
    return left.track === right.track && left.startFrame < right.startFrame + right.durationInFrames && left.startFrame + left.durationInFrames > right.startFrame;
  }
  function mergeIntervals(intervals) {
    const ordered = intervals.toSorted((left, right) => left.min - right.min || left.max - right.max);
    const merged = [];
    for (const interval of ordered) {
      const previous = merged[merged.length - 1];
      if (!previous || interval.min > previous.max + 1) merged.push({ ...interval });
      else previous.max = Math.max(previous.max, interval.max);
    }
    return merged;
  }
  function projectMoveDelta(intervals, requested, min, max) {
    if (min > max) return null;
    const target = Math.min(max, Math.max(min, Math.round(requested)));
    const blocked = intervals.find((interval) => target >= interval.min && target <= interval.max);
    if (!blocked) return target;
    const before = blocked.min - 1;
    const after = blocked.max + 1;
    const candidates = [before, after].filter((value) => value >= min && value <= max);
    if (!candidates.length) return null;
    if (target > 0) return candidates.includes(before) ? before : after;
    if (target < 0) return candidates.includes(after) ? after : before;
    return candidates.toSorted((left, right) => Math.abs(left) - Math.abs(right) || right - left)[0];
  }
  function clampMoveDeltaToTrackGaps(state, moving, movingIds, requestedDelta, bounds = {}) {
    if (!moving.length) return null;
    const originals = new Map(state.items.map((item) => [item.id, item]));
    for (let left = 0; left < moving.length; left += 1) {
      for (let right = left + 1; right < moving.length; right += 1) {
        if (!overlaps(moving[left], moving[right])) continue;
        const originalLeft = originals.get(moving[left].id);
        const originalRight = originals.get(moving[right].id);
        if (!originalLeft || !originalRight || !overlaps(originalLeft, originalRight)) return null;
      }
    }
    const min = Math.max(bounds.min ?? Number.NEGATIVE_INFINITY, ...moving.map((item) => -item.startFrame));
    const max = bounds.max ?? Number.POSITIVE_INFINITY;
    const intervals = [];
    for (const item of moving) {
      for (const obstacle of state.items) {
        if (movingIds.has(obstacle.id) || obstacle.track !== item.track) continue;
        const interval = {
          min: obstacle.startFrame - item.startFrame - item.durationInFrames + 1,
          max: obstacle.startFrame + obstacle.durationInFrames - item.startFrame - 1
        };
        if (interval.min <= interval.max) intervals.push(interval);
      }
    }
    return projectMoveDelta(mergeIntervals(intervals), requestedDelta, min, max);
  }
  function trackOverlapPairs(items) {
    const byTrack = /* @__PURE__ */ new Map();
    for (const item of items) {
      const lane = byTrack.get(item.track) ?? [];
      lane.push(item);
      byTrack.set(item.track, lane);
    }
    const pairs = /* @__PURE__ */ new Set();
    for (const [track, lane] of byTrack) {
      const ordered = lane.toSorted((left, right) => left.startFrame - right.startFrame);
      for (let left = 0; left < ordered.length; left += 1) {
        const leftItem = ordered[left];
        const leftEnd = leftItem.startFrame + leftItem.durationInFrames;
        for (let right = left + 1; right < ordered.length; right += 1) {
          const rightItem = ordered[right];
          if (rightItem.startFrame >= leftEnd) break;
          const ids = [leftItem.id, rightItem.id].toSorted();
          pairs.add(`${track}\0${ids[0]}\0${ids[1]}`);
        }
      }
    }
    return pairs;
  }
  function introducesTrackOverlap(before, after) {
    if (before.items === after.items) return false;
    const existing = trackOverlapPairs(before.items);
    return [...trackOverlapPairs(after.items)].some((pair) => !existing.has(pair));
  }

  // third_party/openchatcut-card/src/editor/linkGroups.ts
  var unique = (ids) => [...new Set(ids)];
  var LINKED_MODES = /* @__PURE__ */ new Set(["linked"]);
  var MOVE_LOCK_MODES = /* @__PURE__ */ new Set(["linked", "sync-lock"]);
  function memberIds(state, seeds, modes) {
    const result = new Set(seeds);
    let changed = true;
    while (changed) {
      changed = false;
      for (const group of state.linkGroups ?? []) {
        if (!modes.has(group.mode) || !group.itemIds.some((id) => result.has(id))) continue;
        for (const id of group.itemIds) {
          if (result.has(id)) continue;
          result.add(id);
          changed = true;
        }
      }
    }
    return [...result];
  }
  function linkedItemIds(state, seeds) {
    return memberIds(state, seeds, LINKED_MODES);
  }
  function moveLockedItemIds(state, seeds) {
    return memberIds(state, seeds, MOVE_LOCK_MODES);
  }
  function maintainLinkGroups(groups, remainingItemIds) {
    if (!groups) return void 0;
    const next = groups.flatMap((group) => {
      const itemIds = unique(group.itemIds).filter((id) => remainingItemIds.has(id));
      if (itemIds.length < 2) return [];
      return [{ ...group, itemIds, anchorItemId: itemIds.includes(group.anchorItemId) ? group.anchorItemId : itemIds[0] }];
    });
    return next.length ? next : void 0;
  }
  function unlinkItems(state, itemIds, mode) {
    const removed = new Set(itemIds);
    const next = (state.linkGroups ?? []).flatMap((group) => {
      if (mode && group.mode !== mode) return [group];
      const kept = group.itemIds.filter((id) => !removed.has(id));
      if (kept.length < 2) return [];
      return [{ ...group, itemIds: kept, anchorItemId: kept.includes(group.anchorItemId) ? group.anchorItemId : kept[0] }];
    });
    if (next.length === (state.linkGroups ?? []).length && next.every((group, index) => group === state.linkGroups?.[index])) return state;
    return { ...state, linkGroups: next.length ? next : void 0 };
  }
  function locked(state, ids, destinationTrack) {
    if (destinationTrack && state.tracks?.[destinationTrack]?.locked) return true;
    return state.items.some((item) => ids.has(item.id) && state.tracks?.[item.track]?.locked);
  }
  function moveItemWithGroups(state, id, nextStartFrame, destinationTrack) {
    const target = state.items.find((item) => item.id === id);
    if (!target) return state;
    const ids = new Set(moveLockedItemIds(state, [id]));
    if (locked(state, ids, destinationTrack)) return state;
    const requestedDelta = nextStartFrame - target.startFrame;
    if (requestedDelta === 0 && (!destinationTrack || destinationTrack === target.track)) return state;
    const moving = state.items.filter((item) => ids.has(item.id)).map((item) => item.id === id && destinationTrack ? { ...item, track: destinationTrack } : item);
    const delta = clampMoveDeltaToTrackGaps(state, moving, ids, requestedDelta);
    if (delta === null) return state;
    const replacements = new Map(moving.map((item) => [
      item.id,
      { ...item, startFrame: item.startFrame + delta }
    ]));
    return {
      ...state,
      items: state.items.map((item) => replacements.get(item.id) ?? item)
    };
  }
  function retimeItemWithGroups(state, id, targetPatch) {
    const target = state.items.find((item) => item.id === id);
    if (!target) return state;
    const ids = new Set(linkedItemIds(state, [id]));
    if (locked(state, ids)) return state;
    if (ids.size === 1) {
      return { ...state, items: state.items.map((item) => item.id === id ? { ...item, ...targetPatch } : item) };
    }
    const startDelta = targetPatch.startFrame - target.startFrame;
    const oldEnd = target.startFrame + target.durationInFrames;
    const endDelta = targetPatch.startFrame + targetPatch.durationInFrames - oldEnd;
    const sourceDelta = (targetPatch.srcInFrame ?? 0) - (target.srcInFrame ?? 0);
    const sourceTimelineDelta = sourceFramesToTimelineFrames(target, sourceDelta);
    const replacements = /* @__PURE__ */ new Map([[id, { ...target, ...targetPatch }]]);
    for (const item of state.items) {
      if (!ids.has(item.id) || item.id === id) continue;
      const nextStart = item.startFrame + startDelta;
      const nextDuration = item.durationInFrames + endDelta - startDelta;
      const nextSrcIn = (item.srcInFrame ?? 0) + timelineFramesToSourceFrames(item, sourceTimelineDelta);
      if (nextStart < 0 || nextDuration < 1 || nextSrcIn < 0) return null;
      replacements.set(item.id, {
        ...item,
        startFrame: nextStart,
        durationInFrames: nextDuration,
        srcInFrame: nextSrcIn
      });
    }
    return { ...state, items: state.items.map((item) => replacements.get(item.id) ?? item) };
  }
  function expandSyncLockShifts(state, initial) {
    const shifts = new Map(initial);
    let changed = true;
    while (changed) {
      changed = false;
      for (const group of state.linkGroups ?? []) {
        if (group.mode !== "sync-lock") continue;
        const deltas = [...new Set(group.itemIds.flatMap((id) => shifts.has(id) ? [shifts.get(id)] : []))];
        if (!deltas.length) continue;
        if (deltas.length > 1) return null;
        const delta = deltas[0];
        for (const id of group.itemIds) {
          const current = shifts.get(id);
          if (current !== void 0 && current !== delta) return null;
          if (current === void 0) {
            shifts.set(id, delta);
            changed = true;
          }
        }
      }
    }
    return shifts;
  }
  function applyRippleShifts(state, initial, protectedIds = /* @__PURE__ */ new Set()) {
    const shifts = expandSyncLockShifts(state, initial);
    if (!shifts) return null;
    for (const item of state.items) {
      const delta = shifts.get(item.id);
      if (delta === void 0 || protectedIds.has(item.id)) continue;
      if (state.tracks?.[item.track]?.locked || item.startFrame + delta < 0) return null;
    }
    if ([...protectedIds].some((id) => shifts.has(id))) return null;
    return {
      ...state,
      items: state.items.map((item) => {
        const delta = shifts.get(item.id);
        return delta === void 0 ? item : { ...item, startFrame: item.startFrame + delta };
      })
    };
  }
  function removeItemsWithGroups(state, seedIds, ripple = false) {
    const removeIds = new Set(linkedItemIds(state, seedIds));
    const removed = state.items.filter((item) => removeIds.has(item.id));
    if (!removed.length || removed.some((item) => state.tracks?.[item.track]?.locked)) return state;
    let next = { ...state, items: state.items.filter((item) => !removeIds.has(item.id)) };
    if (ripple) {
      const baseShifts = /* @__PURE__ */ new Map();
      for (const gone of removed) {
        const end = gone.startFrame + gone.durationInFrames;
        for (const item of state.items) {
          if (removeIds.has(item.id) || item.track !== gone.track || item.startFrame < end) continue;
          baseShifts.set(item.id, (baseShifts.get(item.id) ?? 0) - gone.durationInFrames);
        }
      }
      const shifted = applyRippleShifts(next, baseShifts);
      if (!shifted) return state;
      next = shifted;
    }
    const remainingIds = new Set(next.items.map((item) => item.id));
    const selectedIds = (state.selectedIds ?? (state.selectedId ? [state.selectedId] : [])).filter((id) => remainingIds.has(id));
    return reconcileTimelineCaptionReferences({
      ...next,
      transitions: (state.transitions ?? []).filter((transition) => !removeIds.has(transition.incomingItemId) && !removeIds.has(transition.outgoingItemId)),
      linkGroups: maintainLinkGroups(state.linkGroups, remainingIds),
      selectedIds,
      selectedId: selectedIds[selectedIds.length - 1] ?? null
    });
  }

  // third_party/openchatcut-card/src/editor/transitionReconcile.ts
  init_define_import_meta_env();
  var SEAM_TOLERANCE_FRAMES = 2;
  function reconcileTransitions(items, transitions) {
    if (!transitions.length) return [];
    const byId = new Map(items.map((item) => [item.id, item]));
    const byTrack = /* @__PURE__ */ new Map();
    for (const item of items) {
      const trackItems = byTrack.get(item.track);
      if (trackItems) trackItems.push(item);
      else byTrack.set(item.track, [item]);
    }
    const reconciled = [];
    for (const transition of transitions) {
      const outgoing = byId.get(transition.outgoingItemId);
      const incoming = byId.get(transition.incomingItemId);
      if (!outgoing || !incoming || outgoing.id === incoming.id) continue;
      if (outgoing.track !== incoming.track || transition.trackId !== incoming.track) continue;
      const audio = isAudioTransition(transition.type);
      if (audio ? outgoing.kind !== "audio" || incoming.kind !== "audio" : outgoing.kind === "audio" || incoming.kind === "audio") continue;
      const seamFrame = incoming.startFrame;
      const trackItems = byTrack.get(incoming.track);
      if (!trackItems) continue;
      let seamCoveredByThirdItem = false;
      for (const candidate of trackItems) {
        if (candidate.id === outgoing.id || candidate.id === incoming.id) continue;
        if (audio ? candidate.kind !== "audio" : candidate.kind === "audio") continue;
        const candidateEnd = candidate.startFrame + candidate.durationInFrames;
        if (candidate.startFrame < seamFrame && candidateEnd > seamFrame) {
          seamCoveredByThirdItem = true;
          break;
        }
      }
      if (seamCoveredByThirdItem) continue;
      let actualOutgoing;
      for (const candidate of trackItems) {
        if (candidate.id === incoming.id) continue;
        if (candidate.startFrame >= seamFrame) continue;
        if (audio ? candidate.kind !== "audio" : candidate.kind === "audio") continue;
        const candidateEnd = candidate.startFrame + candidate.durationInFrames;
        if (candidateEnd > seamFrame + SEAM_TOLERANCE_FRAMES) continue;
        const actualEnd = actualOutgoing ? actualOutgoing.startFrame + actualOutgoing.durationInFrames : -Infinity;
        if (!actualOutgoing || candidateEnd > actualEnd || candidateEnd === actualEnd && candidate.startFrame > actualOutgoing.startFrame) {
          actualOutgoing = candidate;
        }
      }
      if (actualOutgoing?.id !== outgoing.id) continue;
      const seamDelta = incoming.startFrame - (outgoing.startFrame + outgoing.durationInFrames);
      if (Math.abs(seamDelta) > SEAM_TOLERANCE_FRAMES) continue;
      const maxDuration = Math.min(outgoing.durationInFrames, incoming.durationInFrames);
      if (maxDuration < 1) continue;
      const requested = Number.isFinite(transition.durationInFrames) ? Math.round(transition.durationInFrames) : 1;
      const durationInFrames = Math.max(1, Math.min(requested, maxDuration));
      reconciled.push(durationInFrames === transition.durationInFrames ? transition : { ...transition, durationInFrames });
    }
    return reconciled;
  }

  // third_party/openchatcut-card/src/editor/reducerOverwrite.ts
  function splitTimelineItem(s, item, atFrame, newId) {
    const cut = atFrame - item.startFrame;
    const sourceWindow = sourceWindowForTimelineRange(item, 0, cut);
    const wordDriven = item.kind === "audio" && hasOperationalTranscript(item);
    const transcriptCut = wordDriven ? sourceWindowForTimelineRange({ ...item, playbackRate: 1 }, 0, cut).endFrame : sourceWindow.endFrame;
    const transcriptParts = hasOperationalTranscript(item) ? splitClipTranscript(item, s.fps, transcriptCut) : null;
    const keyframeParts = item.keyframes ? splitItemKeyframes(item.keyframes, cut) : null;
    const left = {
      ...item,
      durationInFrames: cut,
      fadeOutFrames: void 0,
      ...transcriptParts ? {
        transcript: transcriptParts.left.transcript,
        deletedWordIdx: transcriptParts.left.deletedWordIdx,
        variants: transcriptParts.left.variants,
        gapCapsMs: transcriptParts.left.gapCapsMs,
        transcriptPlayOrder: void 0
      } : {},
      ...keyframeParts ? { keyframes: keyframeParts[0] } : {}
    };
    const right = {
      ...item,
      id: newId,
      startFrame: atFrame,
      durationInFrames: item.durationInFrames - cut,
      srcInFrame: wordDriven && transcriptParts ? 0 : sourceWindow.endFrame,
      fadeInFrames: void 0,
      ...transcriptParts ? {
        transcript: transcriptParts.right.transcript,
        deletedWordIdx: transcriptParts.right.deletedWordIdx,
        variants: transcriptParts.right.variants,
        gapCapsMs: transcriptParts.right.gapCapsMs,
        transcriptPlayOrder: void 0
      } : {},
      ...keyframeParts ? { keyframes: keyframeParts[1] } : {}
    };
    return [fitItemToDuration(left), fitItemToDuration(right)];
  }
  function remapSplitTransitionEndpoints(transitions, originalId, rightId) {
    if (!transitions?.some((transition) => transition.outgoingItemId === originalId)) return transitions;
    return transitions.map((transition) => transition.outgoingItemId === originalId ? { ...transition, outgoingItemId: rightId } : transition);
  }
  function reconcileOverwriteLaneState(state) {
    const reconciled = reconcileTimelineCaptionReferences(state);
    if (!reconciled.transitions?.length) return reconciled;
    return { ...reconciled, transitions: reconcileTransitions(reconciled.items, reconciled.transitions) };
  }
  function overwriteLaneTarget(state, targetTrackId, id) {
    let target = null;
    for (const item of state.items) {
      if (item.id !== id) continue;
      if (target) return null;
      target = item;
    }
    return target?.track === targetTrackId ? target : null;
  }
  function applyOverwriteLaneAction(state, targetTrackId, action) {
    if (state.tracks?.[targetTrackId]?.locked) return null;
    switch (action.type) {
      case "add": {
        const startFrame = action.startFrame;
        if (action.ripple || action.item.track !== targetTrackId || startFrame === void 0 || !Number.isFinite(startFrame) || startFrame < 0 || !Number.isFinite(action.item.durationInFrames) || action.item.durationInFrames < 1 || state.items.some((item2) => item2.id === action.item.id)) return null;
        const endFrame = startFrame + action.item.durationInFrames;
        if (!Number.isFinite(endFrame)) return null;
        const overlapsTargetLane = state.items.some((item2) => item2.track === targetTrackId && item2.startFrame < endFrame && item2.startFrame + item2.durationInFrames > startFrame);
        if (overlapsTargetLane) return null;
        const item = fitItemToDuration({ ...action.item, startFrame });
        if (item.startFrame !== startFrame || item.durationInFrames !== action.item.durationInFrames) return null;
        return reconcileOverwriteLaneState({
          ...state,
          items: [...state.items, item],
          selectedId: item.id,
          selectedIds: [item.id]
        });
      }
      case "remove": {
        if (action.ripple) return null;
        const target = overwriteLaneTarget(state, targetTrackId, action.id);
        if (!target) return null;
        const remainingIds = new Set(state.items.filter((item) => item.id !== action.id).map((item) => item.id));
        const selectedIds = selectedIdsOf(state).filter((id) => remainingIds.has(id));
        const removed = unlinkItems({
          ...state,
          items: state.items.filter((item) => item.id !== action.id),
          transitions: (state.transitions ?? []).filter((transition) => transition.incomingItemId !== action.id && transition.outgoingItemId !== action.id),
          selectedIds,
          selectedId: selectedIds[selectedIds.length - 1] ?? null
        }, [action.id]);
        return reconcileOverwriteLaneState(removed);
      }
      case "retime": {
        if (action.ripple) return null;
        const target = overwriteLaneTarget(state, targetTrackId, action.id);
        if (!target) return null;
        const patch = retimePatchForItem(state, target, action);
        if (!Number.isFinite(patch.startFrame) || patch.startFrame < 0 || !Number.isFinite(patch.durationInFrames) || patch.durationInFrames < 1 || patch.srcInFrame !== void 0 && (!Number.isFinite(patch.srcInFrame) || patch.srcInFrame < 0) || action.startFrame !== void 0 && patch.startFrame !== action.startFrame || action.durationInFrames !== void 0 && patch.durationInFrames !== action.durationInFrames || action.srcInFrame !== void 0 && patch.srcInFrame !== action.srcInFrame || patch.startFrame === target.startFrame && patch.durationInFrames === target.durationInFrames && patch.srcInFrame === target.srcInFrame) return null;
        const retimed = fitItemToDuration({ ...target, ...patch });
        const unlinked = unlinkItems({
          ...state,
          items: state.items.map((item) => item.id === target.id ? retimed : item)
        }, [target.id]);
        return reconcileOverwriteLaneState(unlinked);
      }
      case "split": {
        const target = overwriteLaneTarget(state, targetTrackId, action.id);
        if (!target || !Number.isFinite(action.atFrame) || action.atFrame <= target.startFrame || action.atFrame >= target.startFrame + target.durationInFrames || state.items.some((item) => item.id === action.newId)) return null;
        const [left, right] = splitTimelineItem(state, target, action.atFrame, action.newId);
        if (left.startFrame !== target.startFrame || left.durationInFrames !== action.atFrame - target.startFrame || right.startFrame !== action.atFrame || right.durationInFrames !== target.startFrame + target.durationInFrames - action.atFrame) return null;
        const splitState = remapSplitTimelineCaptionReferences({
          ...state,
          items: state.items.flatMap((item) => item.id === target.id ? [left, right] : [item]),
          transitions: remapSplitTransitionEndpoints(state.transitions, target.id, right.id)
        }, target.id, right.id);
        const unlinked = unlinkItems(splitState, [target.id]);
        return reconcileOverwriteLaneState(unlinked);
      }
    }
  }
  var OVERLAP_GUARDED_ACTIONS = /* @__PURE__ */ new Set([
    "add",
    "relinkTimelineItem",
    "move",
    "retime",
    "setSpeed",
    "remove",
    "track.tighten",
    "toggleWord",
    "deleteWords",
    "cleanScript",
    "setGapCap",
    "setTranscriptPlayOrder",
    "reorderTrackItems",
    "clearEdits",
    "setFullState"
  ]);

  // third_party/openchatcut-card/src/editor/reducerTimeline.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/reducerClipActions.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/keyframeRegistry.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/clipTransformScale.ts
  init_define_import_meta_env();
  function resolveClipScaleAxes(transform, keyframed) {
    const scaleX = keyframed?.scaleX ?? transform?.scaleX ?? keyframed?.scale ?? transform?.scale ?? 1;
    const scaleY = keyframed?.scaleY ?? transform?.scaleY ?? keyframed?.scale ?? transform?.scale ?? 1;
    return { scaleX, scaleY };
  }
  function uniformScalePatch(scale) {
    return { scale, scaleX: scale, scaleY: scale };
  }

  // third_party/openchatcut-card/src/editor/keyframeRegistry.ts
  var visual = (item) => item.kind !== "audio";
  var roundableVisual = (item) => item.kind !== "audio" && item.kind !== "text";
  var audible = (item) => item.kind === "audio" || item.kind === "video";
  var compact = (value) => String(Number(value.toFixed(2)));
  var percent = (value) => `${compact(value)}%`;
  var scaleRange = {
    valueRange: [0, 10],
    editorRange: [0.1, 3],
    step: 0.05,
    defaultValue: 1,
    format: (value) => `${compact(value * 100)}%`
  };
  var KEYFRAME_PROPERTY_REGISTRY = {
    scale: {
      id: "scale",
      label: "\u7F29\u653E\u6BD4\u4F8B",
      ...scaleRange,
      supports: visual,
      getBaseValue: (item) => {
        const { scaleX, scaleY } = resolveClipScaleAxes(item.transform);
        return Math.abs(scaleX - scaleY) < 1e-6 ? scaleX : item.transform?.scale ?? scaleX;
      },
      // Uniform control keeps axes linked and clears prior non-uniform residue.
      toTransformPatch: (scale) => uniformScalePatch(scale)
    },
    scaleX: {
      id: "scaleX",
      label: "\u6A2A\u5411\u7F29\u653E",
      ...scaleRange,
      supports: visual,
      getBaseValue: (item) => resolveClipScaleAxes(item.transform).scaleX,
      toTransformPatch: (scaleX) => ({ scaleX })
    },
    scaleY: {
      id: "scaleY",
      label: "\u7EB5\u5411\u7F29\u653E",
      ...scaleRange,
      supports: visual,
      getBaseValue: (item) => resolveClipScaleAxes(item.transform).scaleY,
      toTransformPatch: (scaleY) => ({ scaleY })
    },
    x: {
      id: "x",
      label: "\u6C34\u5E73",
      valueRange: [-400, 400],
      editorRange: [-100, 100],
      step: 1,
      defaultValue: 0,
      supports: visual,
      getBaseValue: (item) => item.transform?.x ?? 0,
      toTransformPatch: (x) => ({ x }),
      format: percent
    },
    y: {
      id: "y",
      label: "\u5782\u76F4",
      valueRange: [-400, 400],
      editorRange: [-100, 100],
      step: 1,
      defaultValue: 0,
      supports: visual,
      getBaseValue: (item) => item.transform?.y ?? 0,
      toTransformPatch: (y) => ({ y }),
      format: percent
    },
    rotation: {
      id: "rotation",
      label: "\u65CB\u8F6C",
      valueRange: [-3600, 3600],
      editorRange: [-180, 180],
      step: 1,
      defaultValue: 0,
      supports: visual,
      getBaseValue: (item) => item.transform?.rotation ?? 0,
      toTransformPatch: (rotation) => ({ rotation }),
      format: (value) => `${compact(value)}\xB0`
    },
    opacity: {
      id: "opacity",
      label: "\u900F\u660E",
      valueRange: [0, 1],
      editorRange: [0, 1],
      step: 0.01,
      defaultValue: 1,
      supports: visual,
      getBaseValue: (item) => item.transform?.opacity ?? 1,
      toTransformPatch: (opacity) => ({ opacity }),
      format: (value) => `${compact(value * 100)}%`
    },
    borderRadius: {
      id: "borderRadius",
      label: "\u5706\u89D2",
      valueRange: [0, 1e3],
      editorRange: [0, 500],
      step: 1,
      defaultValue: 0,
      supports: roundableVisual,
      getBaseValue: (item) => item.transform?.borderRadius ?? 0,
      toTransformPatch: (borderRadius) => ({ borderRadius }),
      format: (value) => `${compact(value)}px`
    },
    volume: {
      id: "volume",
      label: "\u97F3\u91CF",
      valueRange: [0, 2],
      editorRange: [0, 2],
      step: 0.05,
      defaultValue: 1,
      supports: audible,
      getBaseValue: (item) => item.volume ?? 1,
      format: (value) => `${compact(value * 100)}%`
    }
  };
  var KEYFRAME_PROPS = Object.freeze(
    Object.keys(KEYFRAME_PROPERTY_REGISTRY)
  );
  var supportsKeyframeProperty = (item, prop) => KEYFRAME_PROPERTY_REGISTRY[prop].supports(item);
  function coerceKeyframeValue(prop, value) {
    const [min, max] = KEYFRAME_PROPERTY_REGISTRY[prop].valueRange;
    return Math.min(max, Math.max(min, value));
  }

  // third_party/openchatcut-card/src/editor/slip.ts
  init_define_import_meta_env();
  var EPSILON = 1e-6;
  function failure(itemId, code, error) {
    return { ok: false, code, itemId, error };
  }
  function planSlip(state, itemId, requestedDeltaInFrames) {
    const item = state.items.find((candidate) => candidate.id === itemId);
    if (!item) return failure(itemId, "unknown-item", `item not found: ${itemId}`);
    if (item.kind !== "video" && item.kind !== "audio") {
      return failure(itemId, "unsupported-kind", `slip is not supported on a ${item.kind} clip`);
    }
    if (state.tracks?.[item.track]?.locked) {
      return failure(itemId, "locked-track", `track ${item.track} is locked`);
    }
    if (!item.src) {
      return failure(itemId, "source-unavailable", "clip has no source media");
    }
    const wordDriven = item.kind === "audio" && hasOperationalTranscript(item);
    let totalSourceFrames;
    let sourceSpan;
    if (wordDriven) {
      totalSourceFrames = editedStreamFrames(
        item.transcript,
        new Set(item.deletedWordIdx ?? []),
        state.fps,
        itemEditOpts(item)
      );
      sourceSpan = item.durationInFrames;
      if (!(totalSourceFrames > 0) || !(sourceSpan > 0)) {
        return failure(itemId, "no-source-handles", "clip has no usable edited transcript stream");
      }
    } else {
      const asset = state.assets?.find((candidate) => candidate.src === item.src);
      if (!asset || !(asset.durationInFrames > 0)) {
        return failure(itemId, "source-unavailable", "source duration is unavailable");
      }
      totalSourceFrames = asset.durationInFrames;
      const zeroBasedWindow = sourceWindowForTimelineRange(
        { ...item, srcInFrame: 0 },
        0,
        item.durationInFrames
      );
      sourceSpan = zeroBasedWindow.endFrame - zeroBasedWindow.startFrame;
    }
    const maxSrcInFrame = Math.max(0, totalSourceFrames - sourceSpan);
    const currentSrcInFrame = Math.max(0, item.srcInFrame ?? 0);
    if (maxSrcInFrame <= EPSILON || currentSrcInFrame > maxSrcInFrame + EPSILON) {
      return failure(itemId, "no-source-handles", "clip has no valid source handles available to slip");
    }
    if (!Number.isFinite(requestedDeltaInFrames)) {
      return failure(itemId, "invalid-delta", "slip needs a finite deltaInFrames");
    }
    const requested = requestedDeltaInFrames;
    const requestedSourceDelta = wordDriven ? requested : timelineFramesToSourceFrames(item, requested);
    const srcInFrame = Math.max(0, Math.min(maxSrcInFrame, currentSrcInFrame + requestedSourceDelta));
    const appliedSourceDelta = srcInFrame - currentSrcInFrame;
    const appliedDeltaInFrames = wordDriven ? appliedSourceDelta : sourceFramesToTimelineFrames(item, appliedSourceDelta);
    const sourceWindow = wordDriven ? { startFrame: srcInFrame, endFrame: srcInFrame + sourceSpan } : sourceWindowForTimelineRange(
      { ...item, srcInFrame },
      0,
      item.durationInFrames
    );
    const minDeltaInFrames = wordDriven ? -currentSrcInFrame : sourceFramesToTimelineFrames(item, -currentSrcInFrame);
    const maxSourceDelta = maxSrcInFrame - currentSrcInFrame;
    const maxDeltaInFrames = wordDriven ? maxSourceDelta : sourceFramesToTimelineFrames(item, maxSourceDelta);
    return {
      ok: true,
      itemId: item.id,
      requestedDeltaInFrames: requested,
      appliedDeltaInFrames,
      srcInFrame,
      sourceDomain: wordDriven ? "edited-stream" : "media",
      sourceWindow,
      minDeltaInFrames,
      maxDeltaInFrames,
      clamped: Math.abs(appliedDeltaInFrames - requested) > EPSILON
    };
  }

  // third_party/openchatcut-card/src/editor/mediaSourceRevision.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/mediaAssetUsage.ts
  init_define_import_meta_env();
  function timelineItemAssetId(item, assets) {
    if (item.sourceAssetId && assets.some((asset) => asset.id === item.sourceAssetId)) {
      return item.sourceAssetId;
    }
    if (item.kind === "motion-graphic" && item.templateId && assets.some((asset) => asset.id === item.templateId)) {
      return item.templateId;
    }
    if (!item.src) return void 0;
    const sameSource = assets.filter((asset) => asset.src === item.src);
    if (sameSource.length === 1) return sameSource[0].id;
    const sameName = sameSource.filter((asset) => asset.name === item.name);
    return sameName.length === 1 ? sameName[0].id : void 0;
  }
  function timelineItemUsesAsset(item, asset, assets) {
    return timelineItemAssetId(item, assets) === asset.id;
  }
  function mapTimelineAssetItems(timeline, asset, assets, map) {
    let changed = false;
    const mapOne = (item) => {
      if (!timelineItemUsesAsset(item, asset, assets)) return item;
      const next = map(item);
      if (next !== item) changed = true;
      return next;
    };
    const items = timeline.items.map(mapOne);
    const multicamGroups = timeline.multicamGroups?.map((group) => {
      const angles = group.angles.map((angle) => {
        const source = mapOne(angle.source);
        return source === angle.source ? angle : { ...angle, source };
      });
      return angles.every((angle, index) => angle === group.angles[index]) ? group : { ...group, angles };
    });
    return changed ? { ...timeline, items, multicamGroups } : timeline;
  }
  function removeAssetFromTimeline(timeline, asset, assets) {
    const removedIds = new Set(timeline.items.filter((item) => timelineItemUsesAsset(item, asset, assets)).map((item) => item.id));
    let removedMulticamAngle = false;
    const collapsedMulticamGroupIds = /* @__PURE__ */ new Set();
    const multicamGroups = timeline.multicamGroups?.flatMap((group) => {
      const angles = group.angles.filter((angle) => !removedIds.has(angle.itemId) && !timelineItemUsesAsset(angle.source, asset, assets));
      if (angles.length !== group.angles.length) removedMulticamAngle = true;
      if (angles.length === group.angles.length) return [group];
      if (angles.length < 2) {
        collapsedMulticamGroupIds.add(group.id);
        return [];
      }
      const angleIds = new Set(angles.map((angle) => angle.id));
      const firstAngleId = angles[0].id;
      return [{
        ...group,
        angles,
        referenceAngleId: angleIds.has(group.referenceAngleId) ? group.referenceAngleId : firstAngleId,
        masterAngleId: angleIds.has(group.masterAngleId) ? group.masterAngleId : firstAngleId,
        evidence: group.evidence.filter((entry) => angleIds.has(entry.angleId)),
        decisions: group.decisions?.filter((entry) => angleIds.has(entry.angleId))
      }];
    });
    if (removedIds.size === 0 && !removedMulticamAngle) return timeline;
    const items = timeline.items.flatMap((item) => {
      if (removedIds.has(item.id)) return [];
      if (!item.multicamGroupId || !collapsedMulticamGroupIds.has(item.multicamGroupId)) return [item];
      const next = { ...item };
      delete next.multicamGroupId;
      delete next.multicamAngleId;
      return [next];
    });
    const remainingIds = new Set(items.map((item) => item.id));
    const selectedIds = (timeline.selectedIds ?? (timeline.selectedId ? [timeline.selectedId] : [])).filter((id) => remainingIds.has(id));
    return reconcileTimelineCaptionReferences({
      ...timeline,
      items,
      transitions: timeline.transitions?.filter((transition) => !removedIds.has(transition.incomingItemId) && !removedIds.has(transition.outgoingItemId)),
      linkGroups: maintainLinkGroups(timeline.linkGroups, remainingIds),
      multicamGroups: multicamGroups?.length ? multicamGroups : void 0,
      selectedIds,
      selectedId: selectedIds[selectedIds.length - 1] ?? null
    });
  }

  // third_party/openchatcut-card/shared/content-hash.ts
  init_define_import_meta_env();
  var SHA256_HEX = /^[0-9a-fA-F]{64}$/;
  function normalizeSha256Hash(value) {
    return typeof value === "string" && SHA256_HEX.test(value) ? value.toLowerCase() : void 0;
  }

  // third_party/openchatcut-card/src/editor/mediaSourceRevision.ts
  function stableValue(value) {
    if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
    if (Array.isArray(value)) return `[${value.map(stableValue).join(",")}]`;
    return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => `${JSON.stringify(key)}:${stableValue(child)}`).join(",")}}`;
  }
  function finite(value) {
    return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
  }
  function hash32(value, seed) {
    let hash = seed >>> 0;
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 16777619) >>> 0;
      hash ^= hash >>> 13;
    }
    return hash.toString(36).padStart(7, "0");
  }
  function createMediaSourceRevision(source) {
    const contentHash = normalizeSha256Hash(source.sourceContentHash);
    if (contentHash) return `source-sha256-${contentHash}`;
    const identity = [
      source.src,
      source.name ?? "",
      source.kind ?? "",
      finite(source.sourceSize),
      finite(source.sourceModifiedAt),
      finite(source.durationInFrames),
      finite(source.width),
      finite(source.height),
      source.code ?? "",
      source.props === void 0 ? "" : stableValue(source.props)
    ].join("\0");
    return `source-v1-${hash32(identity, 2166136261)}${hash32(identity, 2654435769)}`;
  }
  function sourceRevisionOf(source) {
    const contentHash = normalizeSha256Hash(source.sourceContentHash);
    if (contentHash) return createMediaSourceRevision({ ...source, sourceContentHash: contentHash });
    return typeof source.sourceRevision === "string" && source.sourceRevision.length > 0 ? source.sourceRevision : createMediaSourceRevision(source);
  }
  function withMediaSourceRevision(source) {
    const sourceContentHash = normalizeSha256Hash(source.sourceContentHash);
    const { sourceRevision: _sourceRevision, sourceContentHash: _rawContentHash, ...rest } = source;
    return {
      ...rest,
      ...sourceContentHash ? { sourceContentHash } : {},
      sourceRevision: sourceRevisionOf({ ...source, sourceContentHash })
    };
  }
  function revisionAfterRelink(previous, replacement) {
    const prior = sourceRevisionOf(previous);
    const candidate = sourceRevisionOf(replacement);
    if (candidate !== prior) return candidate;
    if (previous.src.startsWith("blob:") && !replacement.src.startsWith("blob:")) return prior;
    return createMediaSourceRevision({
      ...replacement,
      sourceRevision: void 0,
      src: `${replacement.src}\0relink-from:${prior}`
    });
  }

  // third_party/openchatcut-card/src/editor/backgroundFill.ts
  init_define_import_meta_env();
  var DEFAULT_BACKGROUND_FILL_STRENGTH = 50;
  var MIN_STRENGTH = 0;
  var MAX_STRENGTH = 100;
  function isBackgroundFillEligible(state, item) {
    return (item.kind === "video" || item.kind === "image") && item.track === defaultTrackId(state, "video");
  }
  function isBackgroundFillStrength(value) {
    return typeof value === "number" && Number.isInteger(value) && value >= MIN_STRENGTH && value <= MAX_STRENGTH;
  }
  function setBackgroundFillState(state, itemId, enabled, strength) {
    const item = state.items.find((candidate) => candidate.id === itemId);
    if (!item || enabled && !isBackgroundFillEligible(state, item)) return state;
    if (strength !== void 0 && !isBackgroundFillStrength(strength)) return state;
    const storedStrength = strength !== DEFAULT_BACKGROUND_FILL_STRENGTH ? strength : void 0;
    if (item.backgroundFill === true === enabled && (!enabled || strength === void 0 || item.backgroundFillStrength === storedStrength)) return state;
    return {
      ...state,
      items: state.items.map((candidate) => {
        if (candidate.id !== itemId) return candidate;
        const { backgroundFill: _backgroundFill, backgroundFillStrength: _strength, ...rest } = candidate;
        if (!enabled) return rest;
        return storedStrength === void 0 ? { ...rest, backgroundFill: true } : { ...rest, backgroundFill: true, backgroundFillStrength: storedStrength };
      })
    };
  }

  // third_party/openchatcut-card/src/editor/reducerClipActions.ts
  function applyClipAction(s, a) {
    switch (a.type) {
      case "add": {
        if (s.tracks?.[a.item.track]?.locked) return s;
        if (s.items.some((item2) => item2.id === a.item.id)) return s;
        const requestedStart = a.startFrame ?? trackEnd(s, a.item.track);
        if (!Number.isFinite(requestedStart) || requestedStart < 0 || !Number.isFinite(a.item.durationInFrames) || a.item.durationInFrames < 1) return s;
        let baseState = s;
        if (a.ripple) {
          const shifts = new Map(s.items.filter((item2) => item2.track === a.item.track && item2.startFrame >= requestedStart).map((item2) => [item2.id, a.item.durationInFrames]));
          const shifted = applyRippleShifts(s, shifts);
          if (!shifted) return s;
          baseState = shifted;
        }
        const requested = { ...a.item, startFrame: requestedStart };
        const delta = clampMoveDeltaToTrackGaps(
          baseState,
          [requested],
          /* @__PURE__ */ new Set([requested.id]),
          0
        );
        if (delta === null) return s;
        const item = { ...requested, startFrame: requested.startFrame + delta };
        return {
          ...baseState,
          items: [...baseState.items, item],
          selectedId: item.id,
          selectedIds: [item.id]
        };
      }
      case "updateProps":
        if (lockedItem(s, a.id)) return s;
        return {
          ...s,
          items: s.items.map(
            (it) => it.id === a.id ? { ...it, props: { ...it.props, ...a.patch } } : it
          )
        };
      case "relinkTimelineItem": {
        const target = s.items.find((item) => item.id === a.id);
        if (!target || s.tracks?.[target.track]?.locked || !isRelinkableMediaKind(target.kind)) return s;
        const timing = relinkTiming(target, a.durationInFrames, a.kind ?? target.kind);
        if (!timing) return s;
        const {
          sourceAssetId: _sourceAssetId,
          denoisedSrc: _denoisedSrc,
          denoiseStrength: _denoiseStrength,
          sourceTimecode: _sourceTimecode,
          captureClock: _captureClock,
          ...sourceIndependent
        } = target;
        const relinked = {
          ...sourceIndependent,
          ...timing,
          src: a.src,
          name: a.name ?? target.name,
          width: a.width ?? target.width,
          height: a.height ?? target.height,
          kind: a.kind ?? target.kind,
          sourceRevision: "sourceRevision" in a ? a.sourceRevision : target.sourceRevision,
          sourceContentHash: "sourceContentHash" in a ? normalizeSha256Hash(a.sourceContentHash) : target.sourceContentHash,
          sourceSize: "sourceSize" in a ? a.sourceSize : sourceIndependent.sourceSize,
          sourceModifiedAt: "sourceModifiedAt" in a ? a.sourceModifiedAt : sourceIndependent.sourceModifiedAt,
          sourceFilename: "sourceFilename" in a ? a.sourceFilename : target.sourceFilename,
          originalFilePath: "originalFilePath" in a ? a.originalFilePath : target.originalFilePath,
          transcriptStale: target.transcript?.length ? true : target.transcriptStale
        };
        return {
          ...s,
          items: s.items.map((item) => item.id === a.id ? relinked : item)
        };
      }
      case "move": {
        const target = s.items.find((it) => it.id === a.id);
        if (!target) return s;
        return moveItemWithGroups(
          s,
          a.id,
          Math.max(0, a.startFrame ?? target.startFrame),
          a.track
        );
      }
      case "retime": {
        if (a.startFrame !== void 0 && !Number.isFinite(a.startFrame) || a.durationInFrames !== void 0 && !Number.isFinite(a.durationInFrames) || a.srcInFrame !== void 0 && !Number.isFinite(a.srcInFrame)) return s;
        if (s.items.some((it) => it.id === a.id && s.tracks?.[it.track]?.locked)) return s;
        const target = s.items.find((it) => it.id === a.id);
        if (!target) return s;
        const targetPatch = retimePatchForItem(s, target, a);
        const oldEnd = target.startFrame + target.durationInFrames;
        const newEnd = targetPatch.startFrame + targetPatch.durationInFrames;
        const deltaEnd = newEnd - oldEnd;
        const linkedIds = new Set(linkedItemIds(s, [a.id]));
        const grouped = retimeItemWithGroups(s, a.id, targetPatch);
        if (!grouped) return s;
        if (!a.ripple || deltaEnd === 0) return grouped;
        const linkedMembers = s.items.filter((item) => linkedIds.has(item.id));
        const shifts = new Map(s.items.filter((item) => !linkedIds.has(item.id) && linkedMembers.some((member) => item.track === member.track && item.startFrame >= member.startFrame + member.durationInFrames)).map((item) => [item.id, deltaEnd]));
        return applyRippleShifts(grouped, shifts, linkedIds) ?? s;
      }
      case "slip": {
        const plan = planSlip(s, a.id, a.deltaInFrames);
        if (!plan.ok || Math.abs(plan.appliedDeltaInFrames) < 1e-6) return s;
        return {
          ...s,
          items: s.items.map((item) => item.id === a.id ? { ...item, srcInFrame: plan.srcInFrame } : item)
        };
      }
      case "setVolume":
        if (lockedItem(s, a.id)) return s;
        return {
          ...s,
          items: s.items.map((it) => it.id === a.id ? { ...it, volume: Math.max(0, Math.min(2, a.volume)) } : it)
        };
      case "setFade":
        if (lockedItem(s, a.id)) return s;
        return {
          ...s,
          items: s.items.map((it) => {
            if (it.id !== a.id) return it;
            const cap = it.durationInFrames;
            const fadeInFrames = a.fadeInFrames === void 0 ? it.fadeInFrames : capFade(a.fadeInFrames, a.fadeOutFrames === void 0 ? cap - (it.fadeOutFrames ?? 0) : cap);
            const fadeOutFrames = a.fadeOutFrames === void 0 ? it.fadeOutFrames : capFade(a.fadeOutFrames, cap - (fadeInFrames ?? 0));
            return { ...it, fadeInFrames, fadeOutFrames };
          })
        };
      case "setTransform":
        if (lockedItem(s, a.id)) return s;
        return {
          ...s,
          items: s.items.map((it) => it.id === a.id ? { ...it, transform: { ...it.transform, ...a.patch } } : it)
        };
      case "setFilters":
        if (lockedItem(s, a.id)) return s;
        return {
          ...s,
          items: s.items.map((it) => it.id === a.id ? { ...it, filters: { ...it.filters, ...a.patch } } : it)
        };
      case "setBackgroundFill":
        if (lockedItem(s, a.id)) return s;
        return setBackgroundFillState(s, a.id, a.enabled, a.strength);
      case "setZoom":
        if (lockedItem(s, a.id)) return s;
        return {
          ...s,
          items: s.items.map((it) => it.id === a.id ? { ...it, zoom: a.patch === null ? void 0 : { ...it.zoom, ...a.patch } } : it)
        };
      case "setEffects": {
        if (lockedItem(s, a.id)) return s;
        const fxDefs = a.defs?.length ? { ...s.fxDefs, ...Object.fromEntries(a.defs.map((d) => [d.id, d])) } : s.fxDefs;
        return {
          ...s,
          ...fxDefs !== s.fxDefs ? { fxDefs } : {},
          items: s.items.map((it) => it.id === a.id ? { ...it, effects: a.effects.length ? a.effects : void 0 } : it)
        };
      }
      case "replaceMedia":
        if (lockedItem(s, a.id)) return s;
        return {
          ...s,
          items: s.items.map((it) => it.id === a.id ? {
            id: it.id,
            track: it.track,
            startFrame: it.startFrame,
            durationInFrames: it.durationInFrames,
            kind: "video",
            name: it.name,
            src: a.src,
            sourceRevision: createMediaSourceRevision({ src: a.src, kind: "video", durationInFrames: it.durationInFrames }),
            volume: it.volume ?? 1
          } : it)
        };
      case "setSpeed": {
        if (lockedItem(s, a.id)) return s;
        const target = s.items.find((it) => it.id === a.id);
        if (!target) return s;
        if (target.kind === "audio" && hasOperationalTranscript(target)) return s;
        const rate = Math.max(0.1, Math.min(8, a.rate));
        const sourceSpan = timelineFramesToSourceFrames(target, target.durationInFrames);
        const durationInFrames = Math.max(1, Math.round(sourceSpan / rate));
        const oldEnd = target.startFrame + target.durationInFrames;
        const deltaEnd = target.startFrame + durationInFrames - oldEnd;
        const rippled = deltaEnd === 0 ? null : contiguousFollowers(s.items, target.track, oldEnd);
        return {
          ...s,
          items: s.items.map((it) => {
            if (it.id === a.id) {
              return {
                ...it,
                playbackRate: rate,
                durationInFrames,
                ...it.keyframes ? { keyframes: scaleItemKeyframes(it.keyframes, durationInFrames / it.durationInFrames) } : {}
              };
            }
            if (rippled?.has(it.id)) {
              return { ...it, startFrame: Math.max(0, it.startFrame + deltaEnd) };
            }
            return it;
          })
        };
      }
      case "reframeKeyframe":
        if (lockedItem(s, a.id)) return s;
        return {
          ...s,
          items: s.items.map((it) => {
            if (it.id !== a.id) return it;
            const zoom = it.zoom ?? {};
            const curve = zoom.reframeCurve ?? EMPTY_CURVE;
            const keyframes = [
              ...curve.keyframes.filter((k) => k.frame !== a.frame),
              { frame: a.frame, focalPointX: a.focalPointX, focalPointY: a.focalPointY, magnification: a.magnification }
            ].sort((x, y) => x.frame - y.frame);
            return { ...it, zoom: { ...zoom, reframeCurve: { ...curve, keyframes } } };
          })
        };
      case "removeReframeKeyframe":
        if (lockedItem(s, a.id)) return s;
        return {
          ...s,
          items: s.items.map((it) => {
            if (it.id !== a.id || !it.zoom?.reframeCurve) return it;
            const keyframes = it.zoom.reframeCurve.keyframes.filter((k) => k.frame !== a.frame);
            const reframeCurve = keyframes.length ? { ...it.zoom.reframeCurve, keyframes } : void 0;
            return { ...it, zoom: { ...it.zoom, reframeCurve } };
          })
        };
      case "setKeyframe": {
        const target = s.items.find((x) => x.id === a.id);
        if (!target || !supportsKeyframeProperty(target, a.prop) || lockedItem(s, a.id) || !Number.isFinite(a.frame) || !Number.isFinite(a.value)) return s;
        const frame = Math.max(0, Math.round(a.frame));
        const value = coerceKeyframeValue(a.prop, a.value);
        return {
          ...s,
          items: s.items.map((it) => it.id === a.id ? { ...it, keyframes: { ...it.keyframes, [a.prop]: upsertKeyframe(it.keyframes?.[a.prop], frame, value, a.easing) } } : it)
        };
      }
      case "removeKeyframe": {
        const target = s.items.find((x) => x.id === a.id);
        if (lockedItem(s, a.id) || !target?.keyframes?.[a.prop]?.some((k) => k.frame === a.frame)) return s;
        return {
          ...s,
          items: s.items.map((it) => {
            if (it.id !== a.id) return it;
            const rest = it.keyframes[a.prop].filter((k) => k.frame !== a.frame);
            const { [a.prop]: _gone, ...others } = it.keyframes;
            const keyframes = rest.length ? { ...others, [a.prop]: rest } : others;
            return { ...it, keyframes: Object.keys(keyframes).length ? keyframes : void 0 };
          })
        };
      }
      case "clearKeyframes": {
        const target = s.items.find((x) => x.id === a.id);
        if (lockedItem(s, a.id) || !target?.keyframes || a.prop && !target.keyframes[a.prop]) return s;
        return {
          ...s,
          items: s.items.map((it) => {
            if (it.id !== a.id || !it.keyframes) return it;
            if (!a.prop) return { ...it, keyframes: void 0 };
            const { [a.prop]: _gone, ...rest } = it.keyframes;
            return { ...it, keyframes: Object.keys(rest).length ? rest : void 0 };
          })
        };
      }
      default:
        return void 0;
    }
  }

  // third_party/openchatcut-card/src/editor/reducerTrackActions.ts
  init_define_import_meta_env();
  function applyTrackAction(s, a, reduceTimeline) {
    switch (a.type) {
      case "addTransition": {
        const inItem = s.items.find((x) => x.id === a.incomingItemId);
        if (!inItem) return s;
        const audioTr = isAudioTransition(a.transType);
        if (audioTr) {
          if (inItem.kind !== "audio") return s;
        } else if (inItem.kind === "audio") {
          return s;
        }
        const prior = s.items.filter(
          (x) => x.id !== inItem.id && x.track === inItem.track && (audioTr ? x.kind === "audio" : x.kind !== "audio") && x.startFrame + x.durationInFrames <= inItem.startFrame + 2
        );
        if (!prior.length) return s;
        const out = prior.reduce((best, x) => x.startFrame + x.durationInFrames > best.startFrame + best.durationInFrames ? x : best);
        if (inItem.startFrame - (out.startFrame + out.durationInFrames) > 2) return s;
        const maxL = Math.max(2, Math.min(out.durationInFrames, inItem.durationInFrames));
        const defaultL = audioTr ? Math.min(15, maxL) : Math.min(30, maxL);
        const L = Math.max(2, Math.min(a.durationInFrames ?? defaultL, maxL));
        const t = {
          id: a.id,
          type: a.transType,
          durationInFrames: L,
          outgoingItemId: out.id,
          incomingItemId: inItem.id,
          trackId: inItem.track,
          enabled: true,
          // custom-shader: carry the generated GLSL onto the item so it persists + renders after reload
          ...a.custom ? { customFrag: a.custom.frag, customUniforms: a.custom.uniforms, customLabel: a.custom.label } : {}
        };
        const others = (s.transitions ?? []).filter((x) => x.incomingItemId !== inItem.id);
        return { ...s, transitions: [...others, t] };
      }
      case "addMarker":
        return { ...s, markers: [...s.markers ?? [], a.marker] };
      case "updateMarker":
        return { ...s, markers: (s.markers ?? []).map((m) => m.id === a.id ? { ...m, ...a.patch } : m) };
      case "removeMarker":
        return { ...s, markers: (s.markers ?? []).filter((m) => m.id !== a.id) };
      case "setTransition":
        return {
          ...s,
          transitions: (s.transitions ?? []).map((t) => {
            if (t.id !== a.id) return t;
            const merged = { ...t, ...a.patch };
            if (a.patch.durationInFrames !== void 0) {
              const out = s.items.find((x) => x.id === t.outgoingItemId);
              const inc = s.items.find((x) => x.id === t.incomingItemId);
              const maxL = Math.max(2, Math.min(out?.durationInFrames ?? 2, inc?.durationInFrames ?? 2));
              merged.durationInFrames = Math.max(2, Math.min(merged.durationInFrames, maxL));
            }
            return merged;
          })
        };
      case "removeTransition":
        return { ...s, transitions: (s.transitions ?? []).filter((t) => t.id !== a.id) };
      case "duplicate": {
        const it = s.items.find((x) => x.id === a.id);
        if (!it || !a.newId || s.items.some((item) => item.id === a.newId) || s.tracks?.[it.track]?.locked) return s;
        const copy = { ...it, id: a.newId, props: { ...it.props }, startFrame: trackEnd(s, it.track) };
        return { ...s, items: [...s.items, copy], selectedId: copy.id, selectedIds: [copy.id] };
      }
      case "clear":
        return reconcileTimelineCaptionReferences({
          ...s,
          items: [],
          selectedId: null,
          selectedIds: [],
          linkGroups: void 0,
          multicamGroups: void 0
        });
      case "setCanvas":
        return { ...s, width: a.width, height: a.height, fit: a.fit ?? s.fit ?? "contain" };
      case "toggleTrack": {
        const trackCaptions = captionsOnTrack(s, a.track);
        if (a.flag === "hidden" && trackKind(s, a.track) === "caption" && trackCaptions) {
          return withTrackCaptions(s, { ...trackCaptions, enabled: !trackCaptions.enabled }, a.track);
        }
        const cur = s.tracks?.[a.track] ?? {};
        return { ...s, tracks: { ...s.tracks, [a.track]: { ...cur, [a.flag]: !cur[a.flag] } } };
      }
      case "track.create": {
        const audioConfig = a.track.kind === "caption" ? { role: void 0, audioRouting: void 0 } : { role: a.track.role, audioRouting: a.track.audioRouting };
        return {
          ...s,
          trackOrder: placeTrack(s, a.track.id, a.track.kind, a.order),
          tracks: { ...s.tracks, [a.track.id]: { kind: a.track.kind, name: a.track.name, ...a.track.kind === "caption" ? { captions: null } : {}, ...audioConfig } }
        };
      }
      case "track.update": {
        if (!timelineTrackIds(s).includes(a.track)) return s;
        const primaryCaption = defaultTrackId(s, "caption");
        if (a.patch.order !== void 0 && primaryCaption && s.tracks?.[primaryCaption]?.captions === void 0 && s.captions) {
          return reduceTimeline(withTrackCaptions(s, s.captions, primaryCaption), a);
        }
        const current = s.tracks?.[a.track] ?? { kind: trackKind(s, a.track) };
        const { order, role, audioRouting, ...rest } = a.patch;
        const next = { ...current, ...rest };
        const isCaption = trackKind(s, a.track) === "caption";
        const captionHidden = isCaption && typeof rest.hidden === "boolean" ? rest.hidden : void 0;
        if (role === null) delete next.role;
        else if (role !== void 0) next.role = role;
        if (audioRouting) {
          if (audioRouting.duckDepthDb === null) delete next.audioRouting;
          else next.audioRouting = { ...next.audioRouting, ...audioRouting };
        }
        if (next.role !== "follower") delete next.audioRouting;
        if (isCaption) {
          delete next.hidden;
          delete next.muted;
          delete next.role;
          delete next.audioRouting;
        }
        let trackOrder = timelineTrackIds(s);
        if (order !== void 0) {
          const kind = trackKind(s, a.track);
          trackOrder = placeTrack(s, a.track, kind, Math.round(order));
        }
        let nextState = { ...s, trackOrder, tracks: { ...s.tracks, [a.track]: next } };
        if (order !== void 0 && isCaption) {
          const primary = defaultTrackId(nextState, "caption");
          nextState = { ...nextState, captions: primary ? captionsOnTrack(nextState, primary) : null };
        }
        const trackCaptions = captionsOnTrack(s, a.track);
        return captionHidden === void 0 || !trackCaptions ? nextState : withTrackCaptions(nextState, { ...trackCaptions, enabled: !captionHidden }, a.track);
      }
      case "track.delete": {
        const remove = new Set(a.tracks);
        const ownsCaptions = [...remove].some((id) => !!captionsOnTrack(s, id));
        if (!remove.size || ownsCaptions || s.items.some((item) => remove.has(item.track)) || (s.transitions ?? []).some((transition) => remove.has(transition.trackId))) return s;
        const ids = timelineTrackIds(s);
        const remaining = ids.filter((id) => !remove.has(id));
        if (!remaining.some((id) => trackKind(s, id) === "video")) return s;
        const tracks = { ...s.tracks };
        for (const id of remove) delete tracks[id];
        const next = { ...s, trackOrder: remaining, tracks };
        const primary = defaultTrackId(next, "caption");
        return { ...next, captions: primary ? captionsOnTrack(next, primary) : null };
      }
      case "track.tighten": {
        if (s.tracks?.[a.track]?.locked) return s;
        const clips = s.items.filter((item) => item.track === a.track).sort((x, y) => x.startFrame - y.startFrame);
        if (clips.length < 2) return s;
        let cursor = clips[0].startFrame + clips[0].durationInFrames;
        const starts = /* @__PURE__ */ new Map();
        for (const clip of clips.slice(1)) {
          starts.set(clip.id, cursor);
          cursor += clip.durationInFrames;
        }
        return { ...s, items: s.items.map((item) => starts.has(item.id) ? { ...item, startFrame: starts.get(item.id) } : item) };
      }
      case "setCaptions":
        return withTrackCaptions(s, a.captions, a.track);
      case "updateCaptions": {
        const target = a.track ?? defaultTrackId(s, "caption") ?? void 0;
        const captions = target ? captionsOnTrack(s, target) : s.captions;
        return captions ? withTrackCaptions(s, { ...captions, ...a.patch }, target) : s;
      }
      case "setCaptionsHidden": {
        let next = { ...s, captionsHidden: a.hidden };
        const targets = captionTrackEntries(next);
        if (targets.length) {
          for (const { id } of targets) {
            const base = captionsOnTrack(next, id) ?? s.captions ?? { enabled: true, template: "plain", pacing: "phrase" };
            next = withTrackCaptions(next, { ...base, enabled: !a.hidden }, id);
          }
        }
        return next;
      }
      case "updateWatermark": {
        const next = { ...s.watermark ?? DEFAULT_WATERMARK, ...a.patch };
        return { ...s, watermark: { ...next, opacity: Math.max(0, Math.min(1, next.opacity)) } };
      }
      default:
        return void 0;
    }
  }

  // third_party/openchatcut-card/src/editor/reducerTranscriptActions.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/transcript/identity.ts
  init_define_import_meta_env();
  var fallbackSequence = 0;
  var randomId = (prefix) => {
    const uuid = globalThis.crypto?.randomUUID?.();
    if (uuid) return `${prefix}_${uuid}`;
    fallbackSequence += 1;
    return `${prefix}_${Date.now().toString(36)}_${fallbackSequence.toString(36)}`;
  };
  function newTranscriptGeneration(words) {
    const transcriptGenerationId = randomId("tg");
    return {
      transcriptGenerationId,
      transcript: words.map((word) => ({ ...word, id: randomId("tw") }))
    };
  }
  function copyTranscriptIdentity(carrier) {
    if (!carrier.transcript?.length) return {};
    return {
      transcript: carrier.transcript.map((word) => ({ ...word })),
      transcriptGenerationId: carrier.transcriptGenerationId,
      transcriptStale: carrier.transcriptStale
    };
  }

  // third_party/openchatcut-card/src/editor/reducerTranscriptActions.ts
  function applyTranscriptAction(s, a) {
    switch (a.type) {
      case "setItemTranscript":
        return {
          ...s,
          items: s.items.map(
            (it) => it.id === a.id ? {
              ...it,
              ...newTranscriptGeneration(a.words),
              transcriptStale: false,
              srcInFrame: it.transcriptStale === true ? 0 : it.srcInFrame,
              deletedWordIdx: [],
              silenceFrames: void 0,
              gapCapsMs: void 0,
              transcriptPlayOrder: void 0,
              cutPadFrames: void 0,
              variants: void 0
            } : it
          )
        };
      case "setItemVariants":
        return hasOperationalTranscript(s.items.find((it) => it.id === a.id)) ? { ...s, items: s.items.map((it) => it.id === a.id ? { ...it, variants: a.variants } : it) } : s;
      case "toggleWord":
        if (!hasOperationalTranscript(s.items.find((it) => it.id === a.id))) return s;
        return {
          ...s,
          items: s.items.map((it) => {
            if (it.id !== a.id) return it;
            const del = new Set(it.deletedWordIdx ?? []);
            if (del.has(a.idx)) del.delete(a.idx);
            else del.add(a.idx);
            return { ...it, deletedWordIdx: [...del], durationInFrames: editedDuration(it, del, s.fps) };
          })
        };
      case "deleteWords":
        if (!hasOperationalTranscript(s.items.find((it) => it.id === a.id))) return s;
        return {
          ...s,
          items: s.items.map((it) => {
            if (it.id !== a.id) return it;
            const del = new Set(it.deletedWordIdx ?? []);
            for (const idx of a.idxs) if (idx >= 0 && idx < it.transcript.length) del.add(idx);
            return { ...it, deletedWordIdx: [...del], durationInFrames: editedDuration(it, del, s.fps) };
          })
        };
      case "cleanScript":
        if (!hasOperationalTranscript(s.items.find((it) => it.id === a.id))) return s;
        return {
          ...s,
          items: s.items.map((it) => {
            if (it.id !== a.id) return it;
            const del = new Set(it.deletedWordIdx ?? []);
            if (a.removeFillers) for (const idx of fillerIndices(it.transcript)) del.add(idx);
            const next = {
              ...it,
              deletedWordIdx: [...del],
              silenceFrames: a.replaceGapCaps ? void 0 : a.silenceFrames,
              gapCapsMs: a.replaceGapCaps ? a.gapCapsMs : it.gapCapsMs,
              cutPadFrames: a.cutPadFrames === void 0 ? it.cutPadFrames : Math.max(0, Math.round(a.cutPadFrames))
            };
            return { ...next, durationInFrames: editedDuration(next, del, s.fps) };
          })
        };
      case "setGapCap": {
        const it = s.items.find((x) => x.id === a.id);
        if (!hasOperationalTranscript(it) || a.afterWordIndex < 0 || a.afterWordIndex >= it.transcript.length) return s;
        const key = String(a.afterWordIndex);
        const prev = it.gapCapsMs ?? {};
        let nextCaps;
        if (a.maxMs == null) {
          if (!(key in prev)) return s;
          const { [key]: _, ...rest } = prev;
          nextCaps = Object.keys(rest).length ? rest : void 0;
        } else {
          const ms = Math.max(0, Math.round(a.maxMs));
          if (prev[key] === ms) return s;
          nextCaps = { ...prev, [key]: ms };
        }
        return {
          ...s,
          items: s.items.map((item) => {
            if (item.id !== a.id) return item;
            const del = new Set(item.deletedWordIdx ?? []);
            const next = { ...item, gapCapsMs: nextCaps };
            return { ...next, durationInFrames: editedDuration(next, del, s.fps) };
          })
        };
      }
      case "setTranscriptPlayOrder": {
        const it = s.items.find((x) => x.id === a.id);
        if (!hasOperationalTranscript(it)) return s;
        const playOrder = a.playOrder;
        if (playOrder == null) {
          if (!it.transcriptPlayOrder?.length) return s;
          const next2 = { ...it, transcriptPlayOrder: void 0 };
          const del2 = new Set(it.deletedWordIdx ?? []);
          return {
            ...s,
            items: s.items.map(
              (item) => item.id === a.id ? { ...next2, durationInFrames: editedDuration(next2, del2, s.fps) } : item
            )
          };
        }
        const n = it.transcript.length;
        const cleaned = playOrder.filter((i) => Number.isInteger(i) && i >= 0 && i < n);
        if (!cleaned.length) return s;
        const next = { ...it, transcriptPlayOrder: cleaned };
        const del = new Set(it.deletedWordIdx ?? []);
        return {
          ...s,
          items: s.items.map(
            (item) => item.id === a.id ? { ...next, durationInFrames: editedDuration(next, del, s.fps) } : item
          )
        };
      }
      case "reorderTrackItems": {
        const onTrack = s.items.filter((it) => it.track === a.track);
        if (onTrack.length < 2) return s;
        const byId = new Map(onTrack.map((it) => [it.id, it]));
        const ordered = a.orderedIds.map((id) => byId.get(id)).filter((x) => !!x);
        if (ordered.length < 2) return s;
        const starts = /* @__PURE__ */ new Map();
        if (a.starts) {
          for (const it of ordered) {
            const pinned = a.starts[it.id];
            if (pinned !== void 0) starts.set(it.id, pinned);
          }
        } else {
          let t = Math.min(...ordered.map((it) => it.startFrame));
          for (const it of ordered) {
            starts.set(it.id, t);
            t += Math.max(1, it.durationInFrames);
          }
        }
        return {
          ...s,
          items: s.items.map(
            (it) => starts.has(it.id) ? { ...it, startFrame: starts.get(it.id) } : it
          )
        };
      }
      case "clearEdits": {
        if (!hasOperationalTranscript(s.items.find((it) => it.id === a.id))) return s;
        return {
          ...s,
          items: s.items.map(
            (it) => it.id === a.id ? { ...it, deletedWordIdx: [], silenceFrames: void 0, gapCapsMs: void 0, transcriptPlayOrder: void 0, durationInFrames: editedDuration(it, /* @__PURE__ */ new Set(), s.fps) } : it
          )
        };
      }
      case "fixTranscriptWord": {
        const it = s.items.find((x) => x.id === a.id);
        if (!hasOperationalTranscript(it)) return s;
        const word = it.transcript[a.wordIndex];
        if (!word || word.text === a.text) return s;
        return {
          ...s,
          items: s.items.map(
            (item) => item.id === a.id ? { ...item, transcript: item.transcript.map((w, i) => i === a.wordIndex ? { ...w, text: a.text } : w) } : item
          )
        };
      }
      case "renameSpeaker": {
        const it = s.items.find((x) => x.id === a.id);
        if (!hasOperationalTranscript(it) || !it.transcript.some((w) => w.speaker === a.from)) return s;
        return {
          ...s,
          items: s.items.map(
            (item) => item.id === a.id ? { ...item, transcript: item.transcript.map((w) => w.speaker === a.from ? { ...w, speaker: a.to } : w) } : item
          )
        };
      }
      case "setItemDenoise": {
        const it = s.items.find((x) => x.id === a.id);
        if (!it || it.kind !== "audio" && it.kind !== "video") return s;
        if (!a.denoisedSrc) {
          if (!it.denoisedSrc) return s;
          return {
            ...s,
            items: s.items.map(
              (item) => item.id === a.id ? { ...item, denoisedSrc: null, denoiseStrength: null } : item
            )
          };
        }
        const nextStrength = a.strength ?? 100;
        if (it.denoisedSrc === a.denoisedSrc && (it.denoiseStrength ?? 100) === nextStrength) return s;
        return {
          ...s,
          items: s.items.map(
            (item) => item.id === a.id ? {
              ...item,
              denoisedSrc: a.denoisedSrc,
              denoiseStrength: nextStrength
            } : item
          )
        };
      }
      default:
        return void 0;
    }
  }

  // third_party/openchatcut-card/src/editor/reducerTimeline.ts
  function reduce(s, a) {
    const applied = fitTimelineItems(applyAction(s, a));
    const next = OVERLAP_GUARDED_ACTIONS.has(a.type) && introducesTrackOverlap(s, applied) ? s : applied;
    if (!TRANSITION_RECONCILING_ACTIONS.has(a.type) || !next.transitions?.length) return next;
    return { ...next, transitions: reconcileTransitions(next.items, next.transitions) };
  }
  function applyAction(s, a) {
    const delegated = applyClipAction(s, a) ?? applyTrackAction(s, a, reduce) ?? applyTranscriptAction(s, a);
    if (delegated) return delegated;
    switch (a.type) {
      case "remove":
        return removeItemsWithGroups(s, [a.id], a.ripple);
      case "split": {
        const item = s.items.find((candidate) => candidate.id === a.id);
        if (!item || s.tracks?.[item.track]?.locked || !a.newId || s.items.some((candidate) => candidate.id === a.newId) || !Number.isFinite(a.atFrame) || a.atFrame <= item.startFrame || a.atFrame >= item.startFrame + item.durationInFrames) return s;
        const [left, right] = splitTimelineItem(s, item, a.atFrame, a.newId);
        return remapSplitTimelineCaptionReferences({
          ...s,
          items: s.items.flatMap((candidate) => candidate.id === a.id ? [left, right] : [candidate]),
          transitions: remapSplitTransitionEndpoints(s.transitions, item.id, right.id)
        }, item.id, right.id);
      }
      case "select": {
        if (a.id === null) return { ...s, selectedId: null, selectedIds: [] };
        const mode = a.mode ?? "replace";
        let ids = selectedIdsOf(s);
        if (mode === "replace") ids = [a.id];
        else if (mode === "toggle") {
          ids = ids.includes(a.id) ? ids.filter((id) => id !== a.id) : [...ids, a.id];
        } else if (mode === "add") {
          if (!ids.includes(a.id)) ids = [...ids, a.id];
        }
        const live = new Set(s.items.map((it) => it.id));
        ids = ids.filter((id) => live.has(id));
        return { ...s, selectedIds: ids, selectedId: ids[ids.length - 1] ?? null };
      }
      case "selectMany": {
        const live = new Set(s.items.map((it) => it.id));
        const ids = a.ids.filter((id) => live.has(id));
        return { ...s, selectedIds: ids, selectedId: ids[ids.length - 1] ?? null };
      }
      case "selectAll": {
        const ids = s.items.map((it) => it.id);
        return { ...s, selectedIds: ids, selectedId: ids[ids.length - 1] ?? null };
      }
      case "setFullState":
        return a.state;
      // atomic commit of a proposal's result (one history step)
      default:
        return s;
    }
  }

  // third_party/openchatcut-card/src/editor/reducerProject.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/sequenceGraph.ts
  init_define_import_meta_env();
  var DEFAULT_SEQUENCE_GRAPH_LIMITS = {
    maxDepth: 16,
    maxNodes: 2048
  };
  var SequenceGraphError = class extends Error {
    code;
    timelineId;
    itemId;
    referencedTimelineId;
    parentFps;
    childFps;
    path;
    limit;
    constructor(details) {
      const message = details.message ?? sequenceErrorMessage(details);
      super(message);
      this.name = "SequenceGraphError";
      this.code = details.code;
      this.timelineId = details.timelineId;
      this.itemId = details.itemId;
      this.referencedTimelineId = details.referencedTimelineId;
      this.parentFps = details.parentFps;
      this.childFps = details.childFps;
      this.path = details.path;
      this.limit = details.limit;
    }
    toJSON() {
      return {
        code: this.code,
        message: this.message,
        timelineId: this.timelineId,
        itemId: this.itemId,
        referencedTimelineId: this.referencedTimelineId,
        parentFps: this.parentFps,
        childFps: this.childFps,
        path: this.path,
        limit: this.limit
      };
    }
  };
  function sequenceErrorMessage(details) {
    switch (details.code) {
      case "SEQUENCE_TIMELINE_MISSING":
        return `Sequence item ${details.itemId ?? "(unknown)"} references missing timeline ${details.referencedTimelineId ?? "(unknown)"}`;
      case "SEQUENCE_FPS_MISMATCH":
        return `Sequence FPS mismatch: parent timeline ${details.timelineId ?? "(unknown)"} is ${details.parentFps ?? "(unknown)"}fps, child timeline ${details.referencedTimelineId ?? "(unknown)"} is ${details.childFps ?? "(unknown)"}fps`;
      case "SEQUENCE_CYCLE":
        return `Sequence cycle detected: ${details.path.join(" -> ")}`;
      case "SEQUENCE_DEPTH_LIMIT":
        return `Sequence nesting exceeds maximum depth ${details.limit}`;
      case "SEQUENCE_NODE_LIMIT":
        return `Sequence render graph exceeds maximum node count ${details.limit}`;
      case "SEQUENCE_DUPLICATE_TIMELINE_ID":
        return `Duplicate timeline id ${details.timelineId ?? "(unknown)"}`;
    }
  }
  function isSequenceGraphError(error) {
    return error instanceof SequenceGraphError;
  }
  function limitsOf(limits) {
    return {
      maxDepth: Math.max(1, Math.floor(limits.maxDepth ?? DEFAULT_SEQUENCE_GRAPH_LIMITS.maxDepth)),
      maxNodes: Math.max(1, Math.floor(limits.maxNodes ?? DEFAULT_SEQUENCE_GRAPH_LIMITS.maxNodes))
    };
  }
  function timelineFpsMatches(parentFps, childFps) {
    if (!Number.isFinite(parentFps) || !Number.isFinite(childFps)) return false;
    if (parentFps === childFps) return true;
    const scale = Math.max(Math.abs(parentFps), Math.abs(childFps));
    return Math.abs(parentFps - childFps) <= Number.EPSILON * scale;
  }
  function createSequenceTraversal(limits) {
    return {
      limits,
      activePath: /* @__PURE__ */ new Set(),
      nodeCount: 0
    };
  }
  function enterSequenceNode(traversal, timeline, path, edge) {
    if (traversal.activePath.has(timeline.id)) {
      const first = path.indexOf(timeline.id);
      throw new SequenceGraphError({
        code: "SEQUENCE_CYCLE",
        timelineId: edge?.owner.id ?? timeline.id,
        itemId: edge?.item.id,
        referencedTimelineId: timeline.id,
        path: first >= 0 ? path.slice(first) : path
      });
    }
    if (path.length > traversal.limits.maxDepth) {
      throw new SequenceGraphError({
        code: "SEQUENCE_DEPTH_LIMIT",
        timelineId: timeline.id,
        path,
        limit: traversal.limits.maxDepth
      });
    }
    traversal.nodeCount += 1;
    if (traversal.nodeCount > traversal.limits.maxNodes) {
      throw new SequenceGraphError({
        code: "SEQUENCE_NODE_LIMIT",
        timelineId: timeline.id,
        path,
        limit: traversal.limits.maxNodes
      });
    }
    traversal.activePath.add(timeline.id);
  }
  function leaveSequenceNode(traversal, timeline) {
    traversal.activePath.delete(timeline.id);
  }
  function timelineIndex(doc) {
    const timelines = /* @__PURE__ */ new Map();
    for (const timeline of doc.timelines) {
      if (timelines.has(timeline.id)) {
        throw new SequenceGraphError({
          code: "SEQUENCE_DUPLICATE_TIMELINE_ID",
          timelineId: timeline.id,
          path: [timeline.id]
        });
      }
      timelines.set(timeline.id, timeline);
    }
    return timelines;
  }
  function referencedTimeline(timelines, owner, item, path) {
    const targetId = item.timelineId;
    const target = typeof targetId === "string" ? timelines.get(targetId) : void 0;
    if (!target) {
      throw new SequenceGraphError({
        code: "SEQUENCE_TIMELINE_MISSING",
        timelineId: owner.id,
        itemId: item.id,
        referencedTimelineId: typeof targetId === "string" ? targetId : void 0,
        path
      });
    }
    if (!timelineFpsMatches(owner.fps, target.fps)) {
      throw new SequenceGraphError({
        code: "SEQUENCE_FPS_MISMATCH",
        timelineId: owner.id,
        itemId: item.id,
        referencedTimelineId: target.id,
        parentFps: owner.fps,
        childFps: target.fps,
        path
      });
    }
    return target;
  }
  function validateSequenceGraph(doc, limits = {}) {
    const resolvedLimits = limitsOf(limits);
    const timelines = timelineIndex(doc);
    const visit = (timeline, path, traversal, edge) => {
      enterSequenceNode(traversal, timeline, path, edge);
      for (const item of timeline.items) {
        if (item.kind !== "sequence") continue;
        const target = referencedTimeline(timelines, timeline, item, [...path, String(item.timelineId ?? "")]);
        visit(target, [...path, target.id], traversal, { owner: timeline, item });
      }
      leaveSequenceNode(traversal, timeline);
    };
    for (const timeline of doc.timelines) {
      visit(timeline, [timeline.id], createSequenceTraversal(resolvedLimits));
    }
  }
  function sequenceGraphError(doc, limits = {}) {
    try {
      validateSequenceGraph(doc, limits);
      return null;
    } catch (error) {
      if (isSequenceGraphError(error)) return error;
      throw error;
    }
  }
  function sequenceReferencesTo(doc, timelineId) {
    return doc.timelines.flatMap((timeline) => timeline.items.filter((item) => item.kind === "sequence" && item.timelineId === timelineId).map((item) => ({ timelineId: timeline.id, itemId: item.id })));
  }
  function sequenceReferenceError(doc, ownerTimelineId, referencedTimelineId, limits = {}) {
    const owner = doc.timelines.find((timeline) => timeline.id === ownerTimelineId);
    if (!owner) {
      return new SequenceGraphError({
        code: "SEQUENCE_TIMELINE_MISSING",
        timelineId: ownerTimelineId,
        path: [ownerTimelineId]
      });
    }
    const target = doc.timelines.find((timeline) => timeline.id === referencedTimelineId);
    if (!target) {
      return new SequenceGraphError({
        code: "SEQUENCE_TIMELINE_MISSING",
        timelineId: ownerTimelineId,
        referencedTimelineId,
        path: [ownerTimelineId, referencedTimelineId]
      });
    }
    const probe = {
      ...owner,
      items: [...owner.items, {
        id: "__sequence_reference_probe__",
        track: owner.trackOrder?.[0] ?? "V1",
        startFrame: 0,
        durationInFrames: 1,
        name: target.name,
        kind: "sequence",
        timelineId: referencedTimelineId
      }]
    };
    return sequenceGraphError({ timelines: doc.timelines.map((timeline) => timeline.id === ownerTimelineId ? probe : timeline) }, limits);
  }
  function resolveTimelineRenderPlan(doc, timelineId, limits = {}) {
    const resolvedLimits = limitsOf(limits);
    const timelines = timelineIndex(doc);
    const root = timelines.get(timelineId);
    if (!root) {
      throw new SequenceGraphError({
        code: "SEQUENCE_TIMELINE_MISSING",
        referencedTimelineId: timelineId,
        path: [timelineId]
      });
    }
    const timelineIds = /* @__PURE__ */ new Set();
    const assetIds = /* @__PURE__ */ new Set();
    const sources = /* @__PURE__ */ new Set();
    const assetsById = new Map(doc.assets.map((asset) => [asset.id, asset]));
    const traversal = createSequenceTraversal(resolvedLimits);
    const collectItemAsset = (item) => {
      if (item.src) {
        sources.add(item.src);
      }
      const assetId = timelineItemAssetId(item, doc.assets);
      if (assetId) assetIds.add(assetId);
      if (item.templateId && assetsById.has(item.templateId)) assetIds.add(item.templateId);
    };
    const visit = (timeline, path, edge) => {
      enterSequenceNode(traversal, timeline, path, edge);
      timelineIds.add(timeline.id);
      let duration = Math.max(1, timeline.fps);
      for (const item of timeline.items) {
        if (item.kind !== "sequence") {
          collectItemAsset(item);
          duration = Math.max(duration, item.startFrame + item.durationInFrames);
          continue;
        }
        const target = referencedTimeline(timelines, timeline, item, [...path, String(item.timelineId ?? "")]);
        visit(target, [...path, target.id], { owner: timeline, item });
        duration = Math.max(duration, item.startFrame + item.durationInFrames);
      }
      leaveSequenceNode(traversal, timeline);
      return duration;
    };
    const durationInFrames = visit(root, [root.id]);
    const assets = [...assetIds].map((id) => assetsById.get(id)).filter((asset) => !!asset);
    return {
      timelineId,
      durationInFrames,
      timelineIds: [...timelineIds],
      nodeCount: traversal.nodeCount,
      assets,
      assetIds: [...assetIds],
      sources: [...sources]
    };
  }

  // third_party/openchatcut-card/src/editor/mediaContentIdentity.ts
  init_define_import_meta_env();
  function canonicalizeMediaAsset(doc, duplicateId, canonicalId) {
    const duplicate = doc.assets.find((asset) => asset.id === duplicateId);
    const canonical = doc.assets.find((asset) => asset.id === canonicalId);
    if (!duplicate || !canonical || duplicate.id === canonical.id) return doc;
    const canonicalRevision = sourceRevisionOf(canonical);
    const copiedTranscript = (item) => copyTranscriptIdentity(
      item.transcript?.length ? item : canonical
    );
    const useCanonical = (item) => ({
      ...item,
      ...copiedTranscript(item),
      sourceAssetId: canonical.id,
      src: canonical.src,
      sourceRevision: canonicalRevision,
      sourceContentHash: normalizeSha256Hash(canonical.sourceContentHash),
      sourceFilename: canonical.sourceFilename,
      originalFilePath: canonical.originalFilePath
    });
    return {
      ...doc,
      assets: doc.assets.filter((asset) => asset.id !== duplicate.id),
      timelines: doc.timelines.map((timeline) => mapTimelineAssetItems(
        timeline,
        duplicate,
        doc.assets,
        useCanonical
      ))
    };
  }

  // third_party/openchatcut-card/src/editor/reducerProject.ts
  var maxOrder = (p) => p.timelines.reduce((m, t) => Math.max(m, t.order), -1);
  var isProjectAction = (a) => a.type.startsWith("tl.") || a.type.startsWith("pool.") || a.type.startsWith("design.");
  var stamp = (next, id, name, order) => {
    const { assets: _derivedAssets, ...persisted } = next;
    return { ...persisted, id, name, order };
  };
  function projectReduce(p, a) {
    if (a.type === "batch") {
      return a.actions.reduce((doc, action) => projectReduce(doc, action), p);
    }
    if (a.type === "addAsset") {
      if (p.assets.some((asset) => asset.id === a.asset.id)) return p;
      return { ...p, assets: [...p.assets, withMediaSourceRevision(a.asset)] };
    }
    if (isProjectAction(a)) {
      switch (a.type) {
        case "tl.create": {
          const activeTimelineId = a.activate === false ? p.activeTimelineId : a.timeline.id;
          const next2 = { ...p, timelines: [...p.timelines, a.timeline], activeTimelineId };
          return sequenceGraphError(next2) ? p : next2;
        }
        case "tl.switch":
          return p.activeTimelineId !== a.id && p.timelines.some((t) => t.id === a.id) ? { ...p, activeTimelineId: a.id } : p;
        case "tl.duplicate": {
          const src = p.timelines.find((t) => t.id === a.id);
          if (!src) return p;
          const copy = {
            ...src,
            id: a.newId,
            name: a.name,
            order: maxOrder(p) + 1,
            selectedId: null,
            hidden: false,
            ...a.retarget ? { width: a.retarget.width, height: a.retarget.height, fit: a.retarget.fit ?? src.fit ?? "contain" } : {}
          };
          const next2 = { ...p, timelines: [...p.timelines, copy], activeTimelineId: a.activate === false ? p.activeTimelineId : copy.id };
          return sequenceGraphError(next2) ? p : next2;
        }
        case "tl.delete": {
          if (p.timelines.length <= 1 || sequenceReferencesTo(p, a.id).length > 0) return p;
          const rest = p.timelines.filter((t) => t.id !== a.id);
          if (rest.length === p.timelines.length) return p;
          const fallback = rest.find((t) => !t.hidden) ?? rest[0];
          const activeTimelineId = p.activeTimelineId === a.id ? fallback.id : p.activeTimelineId;
          return { ...p, timelines: rest, activeTimelineId };
        }
        case "tl.rename":
          return { ...p, timelines: p.timelines.map((t) => t.id === a.id ? { ...t, name: a.name } : t) };
        case "tl.retarget":
          return { ...p, timelines: p.timelines.map((t) => t.id === a.id ? { ...t, width: a.width, height: a.height, fit: a.fit ?? t.fit ?? "contain" } : t) };
        case "tl.setHidden": {
          const visible = p.timelines.filter((t) => !t.hidden);
          if (a.hidden && visible.length <= 1 && visible[0]?.id === a.id) return p;
          const timelines = p.timelines.map((t) => t.id === a.id ? { ...t, hidden: a.hidden } : t);
          const activeTimelineId = a.hidden && p.activeTimelineId === a.id ? timelines.find((t) => !t.hidden)?.id ?? p.activeTimelineId : p.activeTimelineId;
          return { ...p, timelines, activeTimelineId };
        }
        case "tl.setDoc":
          return sequenceGraphError(a.doc) ? p : a.doc;
        // invalid sequence graphs never enter history
        case "pool.createFolder":
          return p.mediaFolders.some((folder) => folder.parentId === a.folder.parentId && folder.name === a.folder.name) ? p : { ...p, mediaFolders: [...p.mediaFolders, a.folder] };
        case "pool.renameFolder": {
          const folder = p.mediaFolders.find((item) => item.id === a.id);
          if (!folder || folder.name === a.name || p.mediaFolders.some((item) => item.id !== a.id && item.parentId === folder.parentId && item.name === a.name)) return p;
          return { ...p, mediaFolders: p.mediaFolders.map((item) => item.id === a.id ? { ...item, name: a.name } : item) };
        }
        case "pool.deleteFolder":
          if (!p.mediaFolders.some((folder) => folder.id === a.id)) return p;
          if (p.assets.some((asset) => asset.folderId === a.id) || p.mediaFolders.some((folder) => folder.parentId === a.id)) return p;
          return { ...p, mediaFolders: p.mediaFolders.filter((folder) => folder.id !== a.id) };
        case "pool.moveAssets": {
          if (a.folderId && !p.mediaFolders.some((folder) => folder.id === a.folderId)) return p;
          const ids = new Set(a.ids);
          if (!p.assets.some((asset) => ids.has(asset.id) && asset.folderId !== a.folderId)) return p;
          return { ...p, assets: p.assets.map((asset) => ids.has(asset.id) ? { ...asset, folderId: a.folderId } : asset) };
        }
        case "pool.updateAsset": {
          const asset = p.assets.find((item) => item.id === a.id);
          if (!asset || Object.entries(a.patch).every(([key, value]) => asset[key] === value)) return p;
          const next2 = { ...asset, ...a.patch };
          const sourceChanged = "code" in a.patch || "props" in a.patch;
          const updated = sourceChanged ? { ...next2, sourceRevision: revisionAfterRelink(asset, { ...next2, sourceRevision: void 0 }) } : next2;
          const timelines = a.patch.name === void 0 || a.patch.name === asset.name ? p.timelines : p.timelines.map((timeline) => mapTimelineAssetItems(
            timeline,
            asset,
            p.assets,
            (item) => ({ ...item, sourceAssetId: asset.id, name: a.patch.name })
          ));
          return {
            ...p,
            assets: p.assets.map((item) => item.id === a.id ? updated : item),
            timelines
          };
        }
        case "pool.setTranscription": {
          const asset = p.assets.find((item) => item.id === a.id);
          if (!asset) return p;
          const patch = "transcript" in a.patch ? {
            ...a.patch,
            ...newTranscriptGeneration(a.patch.transcript ?? []),
            transcriptSourceRevision: a.patch.transcriptSourceRevision ?? sourceRevisionOf(asset),
            transcriptStale: false
          } : a.patch;
          return { ...p, assets: p.assets.map((item) => item.id === a.id ? { ...item, ...patch } : item) };
        }
        case "pool.relinkAsset": {
          const asset = p.assets.find((item) => item.id === a.id);
          if (!asset) return p;
          if (a.durationInFrames !== void 0 && (!Number.isFinite(a.durationInFrames) || a.durationInFrames < 1)) return p;
          const replacement = {
            ...asset,
            src: a.src,
            name: a.name ?? asset.name,
            durationInFrames: a.durationInFrames ?? asset.durationInFrames,
            width: a.width ?? asset.width,
            height: a.height ?? asset.height,
            kind: a.kind ?? asset.kind,
            sourceRevision: a.sourceRevision,
            sourceContentHash: "sourceContentHash" in a ? normalizeSha256Hash(a.sourceContentHash) : asset.sourceContentHash,
            sourceSize: a.sourceSize,
            sourceModifiedAt: a.sourceModifiedAt,
            sourceFilename: "sourceFilename" in a ? a.sourceFilename : asset.sourceFilename,
            originalFilePath: "originalFilePath" in a ? a.originalFilePath : asset.originalFilePath,
            // Exact clocks belong to the old source bytes and must be re-probed.
            sourceTimecode: void 0,
            captureClock: void 0
          };
          const nextSourceRevision = revisionAfterRelink(asset, replacement);
          const sourceChanged = nextSourceRevision !== sourceRevisionOf(asset);
          const nextAsset = {
            ...replacement,
            sourceRevision: nextSourceRevision,
            transcriptStale: sourceChanged && asset.transcript?.length ? true : asset.transcriptStale
          };
          const usesRelinkedAsset = (item) => {
            if (item.kind === "motion-graphic" && item.templateId === a.id) return false;
            return timelineItemUsesAsset(item, asset, p.assets);
          };
          const relinkTimelineItem = (item) => {
            if (!isRelinkableMediaKind(item.kind)) return item;
            const timing = relinkTiming(item, a.durationInFrames, a.kind ?? item.kind);
            if (!timing) return item;
            const {
              denoisedSrc: _staleDenoisedSrc,
              denoiseStrength: _staleDenoiseStrength,
              sourceTimecode: _staleSourceTimecode,
              captureClock: _staleCaptureClock,
              ...sourceIndependent
            } = item;
            return fitItemToDuration({
              ...sourceIndependent,
              ...timing,
              sourceAssetId: asset.id,
              src: a.src,
              sourceRevision: nextAsset.sourceRevision,
              sourceContentHash: nextAsset.sourceContentHash,
              sourceFilename: "sourceFilename" in a ? a.sourceFilename : item.sourceFilename,
              originalFilePath: "originalFilePath" in a ? a.originalFilePath : item.originalFilePath,
              name: a.name ?? item.name,
              width: a.width ?? item.width,
              height: a.height ?? item.height,
              kind: a.kind ?? item.kind,
              transcriptStale: sourceChanged && item.transcript?.length ? true : item.transcriptStale
            });
          };
          const timelines = p.timelines.map((timeline) => {
            const relinked = mapTimelineAssetItems(
              timeline,
              asset,
              p.assets,
              (item) => usesRelinkedAsset(item) ? relinkTimelineItem(item) : item
            );
            const itemsChanged = relinked.items.some((item, index) => item !== timeline.items[index]);
            if (!itemsChanged || !relinked.transitions?.length) return relinked;
            return {
              ...relinked,
              transitions: reconcileTransitions(relinked.items, relinked.transitions)
            };
          });
          if (timelines.some((timeline, index) => introducesTrackOverlap(p.timelines[index], timeline))) return p;
          return {
            ...p,
            assets: p.assets.map((item) => item.id === a.id ? nextAsset : item),
            timelines
          };
        }
        case "pool.canonicalizeAsset":
          return canonicalizeMediaAsset(p, a.duplicateId, a.canonicalId);
        case "pool.removeAsset": {
          const asset = p.assets.find((item) => item.id === a.id);
          if (!asset) return p;
          return {
            ...p,
            assets: p.assets.filter((item) => item.id !== a.id),
            timelines: p.timelines.map((timeline) => removeAssetFromTimeline(timeline, asset, p.assets))
          };
        }
        // Design style represents the project's brand.
        case "design.set":
          return { ...p, designStyle: a.style ?? void 0 };
        case "design.patch":
          return { ...p, designStyle: { colors: [], fonts: [], ...p.designStyle, ...a.patch } };
        default:
          return p;
      }
    }
    const active = activeTimeline(p);
    if (!active) return p;
    const withAssets = { ...active, assets: p.assets };
    const next = reduce(withAssets, a);
    if (next === withAssets) return p;
    const stamped = stamp(next, active.id, active.name, active.order);
    const candidate = { ...p, timelines: p.timelines.map((t) => t.id === active.id ? stamped : t) };
    return sequenceGraphError(candidate) ? p : candidate;
  }

  // third_party/openchatcut-card/src/editor/reducerHistory.ts
  init_define_import_meta_env();
  var HISTORY_LIMIT = 100;
  var pushHistory = (past, doc) => [...past, doc].slice(-HISTORY_LIMIT);
  function reduceHistoryAction(present, action) {
    if (action.type !== "batch") {
      const next2 = projectReduce(present, action);
      return { next: next2, mutating: next2 !== present && MUTATING.has(action.type) };
    }
    let next = present;
    let mutating = false;
    for (const entry of action.actions) {
      const reduced = projectReduce(next, entry);
      if (reduced !== next && MUTATING.has(entry.type)) mutating = true;
      next = reduced;
    }
    return { next, mutating };
  }
  function historyReduce(h, a) {
    if (a.type === "history.beginGesture") return h.gesture ? h : { ...h, gesture: "open" };
    if (a.type === "history.endGesture") return h.gesture ? { ...h, gesture: void 0 } : h;
    if (a.type === "undo") {
      if (!h.past.length) return h;
      const previous = h.past[h.past.length - 1];
      return { past: h.past.slice(0, -1), present: previous, future: [h.present, ...h.future], gesture: void 0 };
    }
    if (a.type === "redo") {
      if (!h.future.length) return h;
      const next2 = h.future[0];
      return { past: pushHistory(h.past, h.present), present: next2, future: h.future.slice(1), gesture: void 0 };
    }
    const { next, mutating } = reduceHistoryAction(h.present, a);
    if (next === h.present) return h;
    if (mutating) {
      if (h.gesture === "pushed") return { ...h, present: next, future: [] };
      return {
        past: pushHistory(h.past, h.present),
        present: next,
        future: [],
        ...h.gesture ? { gesture: "pushed" } : {}
      };
    }
    return { ...h, present: next };
  }

  // third_party/openchatcut-card/src/editor/storeCommandBuilder.ts
  init_define_import_meta_env();

  // third_party/openchatcut-card/src/editor/overwrite.ts
  init_define_import_meta_env();
  function trimStartAction(item, startFrame, endFrame) {
    const localStartFrame = startFrame - item.startFrame;
    const durationInFrames = endFrame - startFrame;
    const sourceWindow = sourceWindowForTimelineRange(
      item.kind === "audio" && hasOperationalTranscript(item) ? { ...item, playbackRate: 1 } : item,
      localStartFrame,
      durationInFrames
    );
    return {
      type: "retime",
      id: item.id,
      startFrame,
      durationInFrames,
      ...item.kind === "video" || item.kind === "audio" ? { srcInFrame: sourceWindow.startFrame } : {}
    };
  }
  function planOverwrite(state, item, startFrame, nextId) {
    const start = Math.max(0, Math.round(startFrame));
    const duration = Math.max(1, Math.round(item.durationInFrames));
    const end = start + duration;
    if (state.tracks?.[item.track]?.locked || state.items.some((candidate) => candidate.id === item.id)) return null;
    const usedIds = new Set(state.items.map((candidate) => candidate.id));
    usedIds.add(item.id);
    const freshId = () => {
      for (let attempt = 0; attempt < 16; attempt += 1) {
        const id = nextId();
        if (!usedIds.has(id)) {
          usedIds.add(id);
          return id;
        }
      }
      return null;
    };
    const operations = [];
    const intersecting = state.items.filter((candidate) => candidate.track === item.track && candidate.startFrame < end && candidate.startFrame + candidate.durationInFrames > start).toSorted((left, right) => left.startFrame - right.startFrame);
    for (const existing of intersecting) {
      const existingStart = existing.startFrame;
      const existingEnd = existing.startFrame + existing.durationInFrames;
      if (start <= existingStart && end >= existingEnd) {
        operations.push({ type: "remove", id: existing.id });
        continue;
      }
      if (start <= existingStart) {
        operations.push(trimStartAction(existing, end, existingEnd));
        continue;
      }
      if (end >= existingEnd) {
        operations.push({ type: "retime", id: existing.id, durationInFrames: start - existingStart });
        continue;
      }
      const middleId = freshId();
      const rightId = freshId();
      if (!middleId || !rightId) return null;
      operations.push(
        { type: "split", id: existing.id, atFrame: start, newId: middleId },
        { type: "split", id: middleId, atFrame: end, newId: rightId },
        { type: "remove", id: middleId }
      );
    }
    operations.push({ type: "add", item: { ...item, durationInFrames: duration }, startFrame: start });
    let preview = state;
    for (const operation of operations) {
      const next = applyOverwriteLaneAction(preview, item.track, operation);
      if (!next) return null;
      preview = next;
    }
    return { actions: [{ type: "setFullState", state: preview }], operations, preview };
  }

  // third_party/openchatcut-card/src/editor/storeCommandBuilder.ts
  var uid = (p) => `${p}_${crypto.randomUUID()}`;
  function buildCommands(dispatch, getDoc) {
    const pickTrack = (ref, kind) => {
      const state = activeTimeline(getDoc());
      const existing = resolveTrackId(state, ref, kind) ?? defaultTrackId(state, kind);
      if (existing) return existing;
      const id = uid("track");
      dispatch({ type: "track.create", track: { id, kind } });
      return id;
    };
    const placeItem = (item, at) => {
      if (!at?.overwrite) {
        dispatch({ type: "add", item, startFrame: at?.startFrame, ripple: at?.ripple });
        return;
      }
      const doc = getDoc();
      const state = { ...activeTimeline(doc), assets: doc.assets };
      const plan = planOverwrite(state, item, at.startFrame ?? 0, () => uid("item"));
      if (plan) dispatch({ type: "batch", label: "Overwrite clip", actions: plan.actions });
    };
    const commitRelink = (action) => {
      const current = getDoc();
      if (projectReduce(current, action) === current) {
        return { ok: false, changed: false, reason: "no-document-change" };
      }
      dispatch(action);
      return { ok: true, changed: true };
    };
    return {
      createTimeline: (opts) => {
        const d = getDoc();
        const base = activeTimeline(d);
        const trackOrder = [uid("track")];
        const t = {
          fps: base.fps,
          width: opts?.width ?? base.width,
          height: opts?.height ?? base.height,
          fit: opts?.fit ?? base.fit,
          items: [],
          selectedId: null,
          trackOrder,
          tracks: { [trackOrder[0]]: { kind: "video" } },
          id: uid("tl"),
          name: opts?.name ?? `\u5E8F\u5217 ${d.timelines.length + 1}`,
          order: maxOrder(d) + 1
        };
        dispatch({ type: "tl.create", timeline: t, activate: opts?.activate });
        return t.id;
      },
      switchTimeline: (id) => dispatch({ type: "tl.switch", id }),
      duplicateTimeline: (id, opts) => {
        const src = getDoc().timelines.find((t) => t.id === id);
        const newId = uid("tl");
        dispatch({ type: "tl.duplicate", id, newId, name: opts?.name ?? `${src?.name ?? "\u5E8F\u5217"} \u526F\u672C`, retarget: opts?.retarget, activate: opts?.activate });
        return newId;
      },
      deleteTimeline: (id) => dispatch({ type: "tl.delete", id }),
      renameTimeline: (id, name) => dispatch({ type: "tl.rename", id, name }),
      retargetTimeline: (id, width, height, fit) => dispatch({ type: "tl.retarget", id, width, height, fit }),
      setTimelineHidden: (id, hidden) => dispatch({ type: "tl.setHidden", id, hidden }),
      applyDoc: (doc) => dispatch({ type: "tl.setDoc", doc }),
      batch: (actions, label) => {
        if (actions.length) dispatch({ type: "batch", actions, label });
      },
      createMediaFolder: (name, parentId) => {
        const existing = getDoc().mediaFolders.find((folder) => folder.parentId === parentId && folder.name === name);
        if (existing) return existing.id;
        const id = uid("bin");
        dispatch({ type: "pool.createFolder", folder: { id, name, parentId } });
        return id;
      },
      renameMediaFolder: (id, name) => dispatch({ type: "pool.renameFolder", id, name }),
      deleteMediaFolder: (id) => dispatch({ type: "pool.deleteFolder", id }),
      moveMediaAssets: (ids, folderId) => dispatch({ type: "pool.moveAssets", ids, folderId }),
      renameMediaAsset: (id, name) => dispatch({ type: "pool.updateAsset", id, patch: { name } }),
      renameMediaAssets: (entries) => dispatch({
        type: "batch",
        actions: entries.map(({ id, name }) => ({ type: "pool.updateAsset", id, patch: { name } })),
        label: "Rename media"
      }),
      setMediaAssetFavorite: (id, favorite) => dispatch({ type: "pool.updateAsset", id, patch: { favorite } }),
      setMediaAssetsFavorite: (ids, favorite) => dispatch({
        type: "batch",
        actions: ids.map((id) => ({ type: "pool.updateAsset", id, patch: { favorite } })),
        label: favorite ? "Favorite media" : "Unfavorite media"
      }),
      editMediaAsset: (id, patch) => dispatch({ type: "pool.updateAsset", id, patch }),
      removeMediaAsset: (id) => dispatch({ type: "pool.removeAsset", id }),
      removeMediaAssets: (ids) => dispatch({
        type: "batch",
        actions: ids.map((id) => ({ type: "pool.removeAsset", id })),
        label: "Delete media"
      }),
      canonicalizeMediaAsset: (duplicateId, canonicalId) => dispatch({
        type: "pool.canonicalizeAsset",
        duplicateId,
        canonicalId
      }),
      relinkMediaAsset: (id, next) => commitRelink({ type: "pool.relinkAsset", id, ...next }),
      relinkTimelineItem: (id, next) => commitRelink({ type: "relinkTimelineItem", id, ...next }),
      addSolidItem: (at) => {
        const id = uid("item");
        dispatch({
          type: "add",
          startFrame: at?.startFrame,
          ripple: at?.ripple,
          item: {
            id,
            track: pickTrack(at?.track, "video"),
            durationInFrames: at?.durationInFrames ?? Math.round(5 * 30),
            kind: "solid",
            name: at?.name ?? "\u7EAF\u8272",
            width: 1920,
            height: 1080,
            props: { color: at?.color ?? "#1a1a1a" }
          }
        });
        return id;
      },
      setDesignStyle: (style) => dispatch({ type: "design.set", style }),
      patchDesignStyle: (patch) => dispatch({ type: "design.patch", patch }),
      addMotionGraphic: (tpl, at) => {
        const item = {
          id: uid("item"),
          track: pickTrack(at?.track, "video"),
          durationInFrames: tpl.durationInFrames,
          kind: "motion-graphic",
          templateId: tpl.id,
          name: tpl.name,
          code: tpl.code,
          props: { ...tpl.props },
          width: tpl.width,
          height: tpl.height
        };
        placeItem(item, at);
      },
      addAudio: (asset, at) => {
        const item = {
          id: uid("item"),
          track: pickTrack(at?.track, "audio"),
          durationInFrames: asset.durationInFrames,
          kind: "audio",
          name: asset.name,
          src: asset.src,
          volume: 1
        };
        placeItem(item, at);
      },
      addTextClip: (at) => {
        const id = uid("item");
        const align = at?.align === "left" || at?.align === "right" ? at.align : "center";
        dispatch({
          type: "add",
          startFrame: at?.startFrame,
          ripple: at?.ripple,
          item: {
            id,
            track: pickTrack(at?.track ?? "V2", "video"),
            // titles default to the top video track
            durationInFrames: at?.durationInFrames ?? 90,
            kind: "text",
            name: at?.name?.trim() || "\u6587\u5B57",
            width: 1920,
            height: 1080,
            props: {
              text: at?.text?.trim() || "\u53CC\u51FB\u7F16\u8F91\u6587\u5B57",
              fontSize: typeof at?.fontSize === "number" && Number.isFinite(at.fontSize) ? at.fontSize : 96,
              color: at?.color?.trim() || "#ffffff",
              fontWeight: typeof at?.fontWeight === "number" && Number.isFinite(at.fontWeight) ? at.fontWeight : 700,
              align
            }
          }
        });
        return id;
      },
      addAsset: (asset) => dispatch({ type: "addAsset", asset }),
      addMediaItem: (asset, at) => {
        const item = asset.kind === "motion-graphic" ? {
          id: uid("item"),
          track: pickTrack(at?.track, "video"),
          durationInFrames: asset.durationInFrames,
          kind: "motion-graphic",
          templateId: asset.id,
          sourceAssetId: asset.id,
          name: asset.name,
          sourceRevision: sourceRevisionOf(asset),
          sourceContentHash: asset.sourceContentHash,
          code: asset.code,
          props: { ...asset.props },
          width: asset.width,
          height: asset.height
        } : {
          id: uid("item"),
          track: pickTrack(at?.track, asset.kind === "audio" ? "audio" : "video"),
          durationInFrames: asset.durationInFrames,
          kind: asset.kind,
          sourceAssetId: asset.id,
          name: asset.name,
          src: asset.src,
          sourceFilename: asset.sourceFilename,
          originalFilePath: asset.originalFilePath,
          sourceRevision: sourceRevisionOf(asset),
          sourceContentHash: asset.sourceContentHash,
          srcInFrame: typeof at?.srcInFrame === "number" ? Math.max(0, Math.round(at.srcInFrame)) : void 0,
          volume: asset.kind === "audio" || asset.kind === "video" ? 1 : void 0,
          width: asset.width,
          height: asset.height,
          // A clip inherits a copy of the asset's ingest transcript,
          // so per-clip word edits never mutate the asset master.
          ...copyTranscriptIdentity(asset)
        };
        placeItem(item, at);
        return item.id;
      },
      addSequence: (timelineId, at) => {
        const doc = getDoc();
        const owner = activeTimeline(doc);
        const referenceError = sequenceReferenceError(doc, owner.id, timelineId);
        if (referenceError) {
          return { ok: false, error: referenceError.message, sequenceError: referenceError.toJSON() };
        }
        const target = doc.timelines.find((timeline) => timeline.id === timelineId);
        if (!target) return { ok: false, error: `Cannot add missing timeline ${timelineId}` };
        const sourceDuration = resolveTimelineRenderPlan(doc, timelineId).durationInFrames;
        const sourceStartFrame = Math.max(0, Math.round(at?.sourceStartFrame ?? 0));
        const availableSourceFrames = Math.max(0, sourceDuration - sourceStartFrame);
        if (availableSourceFrames <= 0) {
          return { ok: false, error: `Timeline ${timelineId} has no source frames available from frame ${sourceStartFrame}` };
        }
        const requestedSourceFrames = Math.min(
          availableSourceFrames,
          Math.max(1, at?.sourceDurationInFrames ?? availableSourceFrames)
        );
        const playbackRate = Math.max(0.1, Math.min(8, at?.playbackRate ?? 1));
        const id = uid("item");
        dispatch({
          type: "add",
          startFrame: at?.startFrame,
          ripple: at?.ripple,
          item: {
            id,
            track: pickTrack(at?.track, "video"),
            durationInFrames: Math.max(1, Math.round(sourceFramesToTimelineFrames({ playbackRate }, requestedSourceFrames))),
            kind: "sequence",
            timelineId,
            name: target.name,
            width: target.width,
            height: target.height,
            srcInFrame: sourceStartFrame,
            playbackRate
          }
        });
        return { ok: true, itemId: id };
      },
      updateItemProps: (id, patch) => dispatch({ type: "updateProps", id, patch }),
      moveItem: (id, to) => {
        const item = activeTimeline(getDoc()).items.find((candidate) => candidate.id === id);
        const track = to.track && item ? pickTrack(to.track, item.kind === "audio" ? "audio" : "video") : to.track;
        dispatch({ type: "move", id, ...to, track });
      },
      setItemTiming: (id, timing) => dispatch({ type: "retime", id, ...timing }),
      slipItem: (id, deltaInFrames) => {
        const result = planSlip(activeEditorState(getDoc()), id, deltaInFrames);
        if (result.ok && Math.abs(result.appliedDeltaInFrames) >= 1e-6) {
          dispatch({ type: "slip", id, deltaInFrames: result.appliedDeltaInFrames });
        }
        return result;
      },
      setItemVolume: (id, volume) => dispatch({ type: "setVolume", id, volume }),
      setItemFade: (id, fade) => dispatch({ type: "setFade", id, ...fade }),
      setItemTransform: (id, patch) => dispatch({ type: "setTransform", id, patch }),
      setItemFilters: (id, patch) => dispatch({ type: "setFilters", id, patch }),
      setItemBackgroundFill: (id, enabled, strength) => dispatch({ type: "setBackgroundFill", id, enabled, strength }),
      setItemZoom: (id, patch) => dispatch({ type: "setZoom", id, patch }),
      setItemEffects: (id, effects, defs) => dispatch({ type: "setEffects", id, effects, defs }),
      setItemSpeed: (id, rate) => dispatch({ type: "setSpeed", id, rate }),
      replaceItemMedia: (id, src) => dispatch({ type: "replaceMedia", id, src }),
      addMarker: (fromFrame, opts) => {
        const marker = {
          id: uid("mk"),
          scope: opts?.scope ?? "project",
          itemId: opts?.itemId,
          fromFrame: Math.max(0, Math.round(fromFrame)),
          durationFrames: Math.max(0, Math.round(opts?.durationFrames ?? 0)),
          note: opts?.note ?? "",
          color: opts?.color ?? "blue"
        };
        dispatch({ type: "addMarker", marker });
        return marker.id;
      },
      updateMarker: (id, patch) => dispatch({ type: "updateMarker", id, patch }),
      removeMarker: (id) => dispatch({ type: "removeMarker", id }),
      setReframeKeyframe: (id, frame, focalPointX, focalPointY, magnification) => dispatch({ type: "reframeKeyframe", id, frame, focalPointX, focalPointY, magnification }),
      removeReframeKeyframe: (id, frame) => dispatch({ type: "removeReframeKeyframe", id, frame }),
      setItemKeyframe: (id, prop, frame, value, easing) => dispatch({ type: "setKeyframe", id, prop, frame, value, easing }),
      removeItemKeyframe: (id, prop, frame) => dispatch({ type: "removeKeyframe", id, prop, frame }),
      clearItemKeyframes: (id, prop) => dispatch({ type: "clearKeyframes", id, prop }),
      addTransition: (incomingItemId, type, durationInFrames, custom) => {
        const id = uid("tr");
        dispatch({ type: "addTransition", id, incomingItemId, transType: type, durationInFrames, custom });
        return id;
      },
      setTransition: (id, patch) => dispatch({ type: "setTransition", id, patch }),
      removeTransition: (id) => dispatch({ type: "removeTransition", id }),
      duplicateItem: (id) => dispatch({ type: "duplicate", id, newId: uid("item") }),
      removeItem: (id) => dispatch({ type: "remove", id }),
      rippleDeleteItem: (id) => dispatch({ type: "remove", id, ripple: true }),
      splitItem: (id, atFrame) => dispatch({ type: "split", id, atFrame, newId: uid("item") }),
      clearTimeline: () => dispatch({ type: "clear" }),
      setAspect: (width, height, fit) => dispatch({ type: "setCanvas", width, height, fit }),
      toggleTrackFlag: (track, flag) => dispatch({ type: "toggleTrack", track, flag }),
      createTrack: (kind, opts) => {
        const id = uid("track");
        dispatch({ type: "track.create", track: { id, kind, name: opts?.name, role: opts?.role, audioRouting: opts?.audioRouting }, order: opts?.order });
        return id;
      },
      createCaptionTrack: (captions, opts) => {
        const id = uid("track");
        dispatch({
          type: "batch",
          label: "Create caption track",
          actions: [
            { type: "track.create", track: { id, kind: "caption", name: opts?.name }, order: opts?.order },
            { type: "setCaptions", captions, track: id }
          ]
        });
        return id;
      },
      updateTrack: (track, patch) => dispatch({ type: "track.update", track, patch }),
      deleteTracks: (tracks) => dispatch({ type: "track.delete", tracks }),
      tightenTrack: (track) => dispatch({ type: "track.tighten", track }),
      setCaptions: (captions, track) => {
        const state = activeTimeline(getDoc());
        const target = track ?? defaultTrackId(state, "caption") ?? void 0;
        if (!captions || target) {
          dispatch({ type: "setCaptions", captions, track: target });
          return;
        }
        const id = uid("track");
        dispatch({
          type: "batch",
          label: "Create caption track",
          actions: [
            { type: "track.create", track: { id, kind: "caption" } },
            { type: "setCaptions", captions, track: id }
          ]
        });
      },
      updateCaptions: (patch, track) => dispatch({ type: "updateCaptions", patch, track }),
      setCaptionsHidden: (hidden) => dispatch({ type: "setCaptionsHidden", hidden }),
      updateWatermark: (patch) => dispatch({ type: "updateWatermark", patch }),
      setItemTranscript: (id, words) => dispatch({ type: "setItemTranscript", id, words }),
      setAssetTranscription: (id, patch) => dispatch({ type: "pool.setTranscription", id, patch }),
      setItemVariants: (id, variants) => dispatch({ type: "setItemVariants", id, variants }),
      toggleWord: (id, idx) => dispatch({ type: "toggleWord", id, idx }),
      deleteWords: (id, idxs) => dispatch({ type: "deleteWords", id, idxs }),
      cleanScript: (id, opts) => dispatch({
        type: "cleanScript",
        id,
        silenceFrames: opts.silenceFrames,
        removeFillers: opts.removeFillers,
        gapCapsMs: opts.gapCapsMs,
        replaceGapCaps: opts.replaceGapCaps
      }),
      setGapCap: (id, afterWordIndex, maxMs) => dispatch({ type: "setGapCap", id, afterWordIndex, maxMs }),
      setTranscriptPlayOrder: (id, playOrder) => dispatch({ type: "setTranscriptPlayOrder", id, playOrder }),
      reorderTrackItems: (track, orderedIds, starts) => dispatch({ type: "reorderTrackItems", track, orderedIds, starts }),
      clearEdits: (id) => dispatch({ type: "clearEdits", id }),
      fixTranscriptWord: (id, wordIndex, text) => dispatch({ type: "fixTranscriptWord", id, wordIndex, text }),
      renameSpeaker: (id, from, to) => dispatch({ type: "renameSpeaker", id, from, to }),
      setItemDenoise: (id, denoisedSrc, strength) => dispatch({ type: "setItemDenoise", id, denoisedSrc, strength }),
      selectItem: (id, opts) => dispatch({ type: "select", id, mode: opts?.mode }),
      selectItems: (ids) => dispatch({ type: "selectMany", ids }),
      selectAll: () => dispatch({ type: "selectAll" }),
      applyState: (state) => dispatch({ type: "setFullState", state }),
      undo: () => dispatch({ type: "undo" }),
      redo: () => dispatch({ type: "redo" }),
      beginHistoryGesture: () => dispatch({ type: "history.beginGesture" }),
      endHistoryGesture: () => dispatch({ type: "history.endGesture" })
    };
  }

  // third_party/openchatcut-card/src/editor/store.ts
  function useEditor(initial) {
    const [h, dispatch] = (0, import_react.useReducer)(historyReduce, { past: [], present: initial, future: [] });
    const doc = h.present;
    const docRef = (0, import_react.useRef)(doc);
    docRef.current = doc;
    const commands = (0, import_react.useMemo)(() => buildCommands(dispatch, () => docRef.current), []);
    const pastRef = (0, import_react.useRef)(h.past);
    pastRef.current = h.past;
    const futureRef = (0, import_react.useRef)(h.future);
    futureRef.current = h.future;
    const getUndoTarget = (0, import_react.useCallback)(() => pastRef.current[pastRef.current.length - 1] ?? null, []);
    const getRedoTarget = (0, import_react.useCallback)(() => futureRef.current[0] ?? null, []);
    return {
      state: activeEditorState(doc),
      doc,
      commands,
      canUndo: h.past.length > 0,
      canRedo: h.future.length > 0,
      getUndoTarget,
      getRedoTarget
    };
  }

  // integrations/muse-cut/card/copy.ts
  init_define_import_meta_env();
  var EN = {
    "Episode {n}": "Episode {n}",
    Episodes: "Episodes",
    Play: "Play",
    Pause: "Pause",
    Export: "Export",
    "Export video": "Export video",
    "Export \u526A\u6620 draft": "Export \u526A\u6620 draft",
    "Exporting\u2026": "Exporting\u2026",
    "Making the draft\u2026": "Making the draft\u2026",
    Open: "Open",
    "Show in Finder": "Show in Finder",
    "Show in folder": "Show in folder",
    Regenerate: "Regenerate",
    Transition: "Transition",
    None: "None",
    Subtitles: "Subtitles",
    Start: "Start",
    End: "End",
    "Subtitle text": "Subtitle text",
    "Start again": "Start again",
    "The video of this episode changed after it was cut; the cut may not match the picture": "The video of this episode changed after it was cut; the cut may not match the picture",
    "Content made by AI": "Content made by AI",
    "Close": "Close",
    Undo: "Undo",
    Redo: "Redo",
    Quote: "Quote",
    "Quote the episode": "Quote the episode",
    Music: "Music",
    "Sound effects": "Sound effects",
    Effects: "Effects",
    Transitions: "Transitions",
    Picture: "Picture",
    "From {s}s on": "From {s}s on",
    "At {s}s": "At {s}s",
    "Pick a segment first": "Pick a segment first",
    "To segment {n}": "To segment {n}",
    Use: "Use",
    Listen: "Listen",
    "Music volume": "Music volume",
    "Original sound volume": "Original sound volume",
    Remove: "Remove",
    "Split at the playhead": "Split at the playhead",
    Delete: "Delete",
    "Zhuque Fangsong": "Zhuque Fangsong",
    "The library could not be read: {reason}": "The library could not be read: {reason}",
    "{name} could not be added: {reason}": "{name} could not be added: {reason}",
    "Try again": "Try again",
    Watermark: "Watermark",
    "To the end": "To the end",
    Place: "Place",
    Size: "Size",
    "Bottom right": "Bottom right",
    "Bottom left": "Bottom left",
    "Top right": "Top right",
    "Top left": "Top left",
    Small: "Small",
    Medium: "Medium",
    Large: "Large"
  };
  var ZH = {
    "Episode {n}": "\u7B2C {n} \u96C6",
    Episodes: "\u96C6\u6570",
    Play: "\u64AD\u653E",
    Pause: "\u6682\u505C",
    Export: "\u5BFC\u51FA",
    "Export video": "\u5BFC\u51FA\u89C6\u9891",
    "Export \u526A\u6620 draft": "\u5BFC\u51FA\u526A\u6620\u8349\u7A3F",
    "Exporting\u2026": "\u6B63\u5728\u5BFC\u51FA\u2026",
    "Making the draft\u2026": "\u6B63\u5728\u51FA\u8349\u7A3F\u2026",
    Open: "\u6253\u5F00",
    "Show in Finder": "\u5728\u8BBF\u8FBE\u4E2D\u663E\u793A",
    "Show in folder": "\u5728\u6587\u4EF6\u5939\u4E2D\u663E\u793A",
    Regenerate: "\u91CD\u65B0\u751F\u6210",
    Transition: "\u8F6C\u573A",
    None: "\u65E0",
    Subtitles: "\u5B57\u5E55",
    Start: "\u5F00\u59CB",
    End: "\u7ED3\u675F",
    "Subtitle text": "\u5B57\u5E55\u6587\u5B57",
    "Start again": "\u91CD\u65B0\u5F00\u59CB",
    "The video of this episode changed after it was cut; the cut may not match the picture": "\u8FD9\u4E00\u96C6\u7684\u89C6\u9891\u5728\u526A\u8F91\u4E4B\u540E\u53D8\u8FC7\u4E86\uFF0C\u526A\u8F91\u53EF\u80FD\u5BF9\u4E0D\u4E0A\u753B\u9762",
    "Content made by AI": "\u5185\u5BB9\u7531AI\u751F\u6210",
    Close: "\u5173\u95ED",
    Undo: "\u64A4\u9500",
    Redo: "\u91CD\u505A",
    Quote: "\u5F15\u7528",
    "Quote the episode": "\u5F15\u7528\u6574\u96C6",
    Music: "\u914D\u4E50",
    "Sound effects": "\u97F3\u6548",
    Effects: "\u7279\u6548",
    Transitions: "\u8F6C\u573A",
    Picture: "\u753B\u9762",
    "From {s}s on": "\u4ECE {s}s \u8D77\u6362",
    "At {s}s": "\u52A0\u5728 {s}s",
    "Pick a segment first": "\u5148\u9009\u4E00\u6BB5",
    "To segment {n}": "\u52A0\u5230\u7B2C {n} \u6BB5",
    Use: "\u7528\u8FD9\u9996",
    Listen: "\u8BD5\u542C",
    "Music volume": "\u914D\u4E50\u97F3\u91CF",
    "Original sound volume": "\u539F\u58F0\u97F3\u91CF",
    Remove: "\u53BB\u6389",
    "Split at the playhead": "\u5728\u64AD\u653E\u5934\u5904\u526A\u5F00",
    Delete: "\u5220\u9664",
    "Zhuque Fangsong": "\u6731\u96C0\u4EFF\u5B8B",
    "The library could not be read: {reason}": "\u66F2\u5E93\u8BFB\u4E0D\u5230\uFF1A{reason}",
    "{name} could not be added: {reason}": "\u300C{name}\u300D\u6CA1\u52A0\u4E0A\uFF1A{reason}",
    "Try again": "\u518D\u8BD5\u4E00\u6B21",
    Watermark: "\u6C34\u5370",
    "To the end": "\u5230\u7ED3\u5C3E",
    Place: "\u4F4D\u7F6E",
    Size: "\u5927\u5C0F",
    "Bottom right": "\u53F3\u4E0B",
    "Bottom left": "\u5DE6\u4E0B",
    "Top right": "\u53F3\u4E0A",
    "Top left": "\u5DE6\u4E0A",
    Small: "\u5C0F",
    Medium: "\u4E2D",
    Large: "\u5927"
  };
  function copyFor(language) {
    const table = (language ?? "").toLowerCase().startsWith("zh") ? ZH : EN;
    return (key, params) => table[key].replace(/\{(\w+)\}/gu, (whole, name) => params !== void 0 && Object.hasOwn(params, name) ? String(params[name]) : whole);
  }

  // integrations/muse-cut/card/cut.ts
  init_define_import_meta_env();

  // integrations/muse-cut/card/effects.ts
  init_define_import_meta_env();
  var SPEEDS = { slow: 0.5, fast: 2 };
  var EFFECTS = [
    ["slow", "\u6162\u653E"],
    ["fast", "\u5FEB\u653E"],
    ["freeze", "\u5B9A\u683C"],
    ["shake", "\u9707\u5C4F"],
    ["mono", "\u9ED1\u767D"],
    ["vignette", "\u6697\u89D2"],
    ["flashback", "\u95EA\u56DE"]
  ];
  var KINDS = /* @__PURE__ */ new Set(["shake", "mono", "vignette", "flashback", "freeze"]);
  function isEffectKind(name) {
    return typeof name === "string" && KINDS.has(name);
  }
  function effectsOf(props) {
    const stored = props?.["effects"];
    if (!Array.isArray(stored)) return [];
    return EFFECTS.map(([kind]) => kind).filter((kind) => isEffectKind(kind) && stored.includes(kind));
  }
  function speedOf(rate) {
    if (rate === void 0 || Math.abs(rate - 1) < 1e-3) return void 0;
    return rate < 1 ? "slow" : "fast";
  }
  function previewLook(effects) {
    const filters = [];
    if (effects.includes("mono")) filters.push("grayscale(1)");
    if (effects.includes("flashback")) filters.push("sepia(.55) saturate(.7) contrast(1.08) brightness(1.08) blur(.4px)");
    return { filter: filters.join(" "), shake: effects.includes("shake"), vignette: effects.includes("vignette") };
  }
  var FREEZE_MS = 1e3;

  // integrations/muse-cut/card/transitions.ts
  init_define_import_meta_env();
  var byDirection = (prefix) => (direction) => `${prefix}${direction}`;
  var TRANSITIONS = {
    "cross-dissolve": { xfade: "fade", fit: "exact", label: "\u53E0\u5316" },
    "dip-to-black": { xfade: "fadeblack", fit: "exact", label: "\u95EA\u9ED1" },
    flash: { xfade: "fadewhite", fit: "exact", label: "\u95EA\u767D" },
    "dip-to-color": { xfade: "fadeblack", fit: "approximate", drops: "the chosen colour; it dips to black", label: "\u95EA\u8272" },
    "soft-wipe": { xfade: byDirection("smooth"), fit: "approximate", drops: "the exact softness of the edge", label: "\u67D4\u5316\u64E6\u9664" },
    "clean-line-wipe": { xfade: byDirection("wipe"), fit: "approximate", drops: "the white line along the edge", label: "\u5212\u7EBF\u64E6\u9664" },
    "whip-pan": { xfade: byDirection("slide"), fit: "approximate", drops: "the motion blur", label: "\u7529\u955C" },
    "circle-wipe": { xfade: "circleopen", fit: "approximate", drops: "the exact easing", label: "\u5706\u5F62\u64E6\u9664" },
    "anticipation-zoom": { xfade: "zoomin", fit: "approximate", drops: "the pull-back before the push", label: "\u63A8\u8FDB" },
    "organic-dissolve": { xfade: "dissolve", fit: "approximate", drops: "the light bloom", label: "\u5149\u6EB6" },
    "glitch-cut": { xfade: "pixelize", fit: "approximate", drops: "the colour split and scan lines", label: "\u6545\u969C\u5207\u6362" },
    "luma-blend": { xfade: "fade", fit: "approximate", drops: "the brightness-driven blend", label: "\u53E0\u52A0" },
    "page-curl": { xfade: "fade", fit: "fallback", drops: "the page curl; ffmpeg has no equivalent" },
    "rack-focus": { xfade: "fade", fit: "fallback", drops: "the focus pull" },
    "impact-shake": { xfade: "fade", fit: "fallback", drops: "the shake" },
    "radial-blur": { xfade: "fade", fit: "fallback", drops: "the radial blur" },
    "custom-shader": { xfade: "fade", fit: "fallback", drops: "the custom shader" }
  };
  function xfadeFor(type, direction = "left") {
    const entry = isTransitionKind(type) ? TRANSITIONS[type] : TRANSITIONS["custom-shader"];
    const name = typeof entry.xfade === "function" ? entry.xfade(direction) : entry.xfade;
    return { name, fit: entry.fit, ...entry.drops === void 0 ? {} : { drops: entry.drops } };
  }
  function isTransitionKind(type) {
    return Object.hasOwn(TRANSITIONS, type);
  }
  function offeredTransitions() {
    return Object.entries(TRANSITIONS).flatMap(([type, entry]) => entry.label === void 0 || !isTransitionKind(type) ? [] : [[type, entry.label]]);
  }
  var clamp = (value) => Math.min(1, Math.max(0, value));
  function lookAt(xfade, progress) {
    const p = clamp(progress);
    const edge = (side) => {
      const hidden = String((1 - p) * 100);
      return side === "left" ? `inset(0 0 0 ${hidden}%)` : side === "right" ? `inset(0 ${hidden}% 0 0)` : side === "up" ? `inset(${hidden}% 0 0 0)` : `inset(0 0 ${hidden}% 0)`;
    };
    if (xfade === "fadeblack" || xfade === "fadewhite") {
      const backdrop = xfade === "fadeblack" ? "#000" : "#fff";
      return { outgoing: { opacity: String(clamp(1 - 2 * p)) }, incoming: { opacity: String(clamp(2 * p - 1)) }, backdrop };
    }
    const wipe = /^(?:wipe|smooth)(left|right|up|down)$/u.exec(xfade);
    if (wipe?.[1] !== void 0) return { outgoing: {}, incoming: { clipPath: edge(wipe[1]) } };
    const slide = /^slide(left|right|up|down)$/u.exec(xfade);
    if (slide?.[1] !== void 0) {
      const axis = slide[1] === "left" || slide[1] === "right" ? "X" : "Y";
      const sign = slide[1] === "left" || slide[1] === "up" ? 1 : -1;
      return { outgoing: { transform: `translate${axis}(${String(-sign * p * 100)}%)` }, incoming: { transform: `translate${axis}(${String(sign * (1 - p) * 100)}%)` } };
    }
    if (xfade === "circleopen") return { outgoing: {}, incoming: { clipPath: `circle(${String(p * 75)}% at 50% 50%)` } };
    if (xfade === "zoomin") return { outgoing: {}, incoming: { opacity: String(p), transform: `scale(${String(1.25 - 0.25 * p)})` } };
    return { outgoing: {}, incoming: { opacity: String(p) } };
  }

  // integrations/muse-cut/card/cut.ts
  var DEFAULT_WATERMARK2 = { id: "watermark", kind: "watermark", text: "\u5185\u5BB9\u7531AI\u751F\u6210", startMs: 0, x: 1025 / 1080, y: 1810 / 1920, size: 44 };
  var SOUND_TRACKS = { bgm: "A3", sfx: "A2" };
  var toMs = (frames2, fps) => Math.round(frames2 * 1e3 / fps);
  function baseSegmentId(itemId) {
    return itemId.replace(/~a$/u, "");
  }
  function segmentOfClip(item) {
    const segment = item.props?.["segment"];
    return typeof segment === "string" && segment !== "" ? segment : baseSegmentId(item.id);
  }
  function versionPlacements(items, segment, fps) {
    const sourceFrames = Math.max(1, Math.floor(segment.ms * fps / 1e3));
    return items.filter((item) => segmentOfClip(item) === segment.id && item.src !== segment.src).map((item) => {
      const wanted = Math.max(0, Math.round((episodeFromMs(item, fps) - segment.fromMs) * fps / 1e3));
      const durationInFrames = Math.min(item.durationInFrames, sourceFrames);
      const srcInFrame = Math.min(wanted, sourceFrames - durationInFrames);
      return { id: item.id, src: segment.src, sourceFrames, epBaseMs: segment.fromMs, srcInFrame, durationInFrames };
    });
  }
  function pictureItems(state) {
    return state.items.filter((item) => item.track === "V1" && item.kind === "video").toSorted((left, right) => left.startFrame - right.startFrame);
  }
  function episodeFromMs(item, fps) {
    const base = item.props?.["epBaseMs"];
    return (typeof base === "number" ? base : 0) + toMs(item.srcInFrame ?? 0, fps);
  }
  function closedStarts(state) {
    let at = 0;
    return pictureItems(state).map((item) => {
      const start = at;
      at += item.durationInFrames;
      return start;
    });
  }
  function closedAt(state, timelineMs) {
    const starts = closedStarts(state);
    const items = pictureItems(state);
    const index = items.findIndex((item2) => timelineMs < toMs(item2.startFrame + item2.durationInFrames, state.fps));
    const item = items[index];
    if (item === void 0) return toMs(items.reduce((sum, other) => sum + other.durationInFrames, 0), state.fps);
    return toMs(starts[index] ?? 0, state.fps) + Math.max(0, timelineMs - toMs(item.startFrame, state.fps));
  }
  function playedOf(state) {
    const items = pictureItems(state);
    return items.map((item) => {
      const into = (state.transitions ?? []).find((transition) => transition.incomingItemId === item.id && transition.enabled !== false);
      const ms = toMs(item.durationInFrames, state.fps);
      const rate = rateOf(item);
      const effects = effectsOf(item.props);
      const played = {
        id: item.id,
        fromMs: toMs(item.startFrame, state.fps),
        ms,
        src: item.src ?? "",
        srcFromMs: toMs(item.srcInFrame ?? 0, state.fps),
        ...rate === 1 ? {} : { rate },
        ...effects.length === 0 ? {} : { effects }
      };
      if (into === void 0) return played;
      const look = xfadeFor(into.type, into.direction);
      return { ...played, transition: { xfade: look.name, ms: Math.min(toMs(into.durationInFrames, state.fps), ms) } };
    });
  }
  function placeCues(cues, state) {
    const items = pictureItems(state);
    const spans = closedSpans(state);
    const placed = [];
    for (const cue of cues) {
      for (const [index, item] of items.entries()) {
        const span = spans[index];
        if (span === void 0) continue;
        const from = episodeFromMs(item, state.fps);
        const rate = rateOf(item);
        const start = Math.max(cue.startMs, from);
        const end = Math.min(cue.endMs, from + span.ms * rate);
        if (end - start < 1) continue;
        placed.push({ cue: cue.id, startMs: span.startMs + Math.round((start - from) / rate), endMs: span.startMs + Math.round((end - from) / rate), text: cue.text });
      }
    }
    return placed.toSorted((left, right) => left.startMs - right.startMs);
  }
  function closedSpans(state) {
    const items = pictureItems(state);
    return closedStarts(state).map((start, index) => {
      const startMs = toMs(start, state.fps);
      return { startMs, ms: toMs(start + (items[index]?.durationInFrames ?? 0), state.fps) - startMs };
    });
  }
  function cutOf(episode, state, cues, options = {}) {
    const items = pictureItems(state);
    const spans = closedSpans(state);
    const volumeOf = (item) => state.items.find((other) => other.track === "A1" && other.startFrame === item.startFrame)?.volume ?? item.volume ?? 1;
    const segments = items.map((item, index) => {
      const span = spans[index] ?? { startMs: 0, ms: toMs(item.durationInFrames, state.fps) };
      const srcInMs = toMs(item.srcInFrame ?? 0, state.fps);
      const rate = rateOf(item);
      const effects = effectsOf(item.props);
      return {
        id: item.id,
        segment: segmentOfClip(item),
        src: item.src ?? "",
        srcInMs,
        srcOutMs: srcInMs + Math.round(span.ms * rate),
        episodeFromMs: episodeFromMs(item, state.fps),
        startMs: span.startMs,
        ms: span.ms,
        volume: volumeOf(item),
        ...effects.length === 0 ? {} : { effects },
        ...rate === 1 ? {} : { rate }
      };
    });
    const sounds = soundsOf(state);
    const transitions = (state.transitions ?? []).filter((transition) => transition.enabled !== false).flatMap((transition) => {
      if (!items.some((item) => item.id === transition.incomingItemId) || !items.some((item) => item.id === transition.outgoingItemId)) return [];
      const direction = transition.direction ?? "left";
      const look = xfadeFor(transition.type, direction);
      return [{ type: transition.type, ms: toMs(transition.durationInFrames, state.fps), direction, from: transition.outgoingItemId, to: transition.incomingItemId, xfade: look.name, fit: look.fit }];
    });
    const last = segments.at(-1);
    return {
      version: 1,
      episode,
      fps: state.fps,
      watermark: options.texts === void 0 ? options.watermark ?? true : options.texts.some((text) => text.kind === "watermark"),
      segments,
      transitions,
      cues,
      ...options.texts === void 0 ? {} : { texts: options.texts },
      timelineCues: placeCues(cues, state),
      totalMs: last === void 0 ? 0 : last.startMs + last.ms,
      ...sounds.length === 0 ? {} : { sounds }
    };
  }
  function rateOf(item) {
    const rate = item.playbackRate;
    return typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : 1;
  }
  function soundsOf(state) {
    const kindOf = (track) => track === SOUND_TRACKS.bgm ? "bgm" : track === SOUND_TRACKS.sfx ? "sfx" : void 0;
    return state.items.flatMap((item) => {
      const kind = kindOf(item.track);
      if (kind === void 0 || item.kind !== "audio" || item.src === void 0) return [];
      const name = item.props?.["name"];
      return [{
        id: item.id,
        kind,
        src: item.src,
        name: typeof name === "string" ? name : item.src.split("/").pop() ?? item.src,
        startMs: toMs(item.startFrame, state.fps),
        ms: toMs(item.durationInFrames, state.fps),
        srcInMs: toMs(item.srcInFrame ?? 0, state.fps),
        volume: item.volume ?? 1
      }];
    }).toSorted((left, right) => left.startMs - right.startMs || left.id.localeCompare(right.id));
  }
  function saveStep(savedKey, key) {
    if (savedKey === void 0) return "seed";
    return key === savedKey ? "skip" : "save";
  }
  function keyOfCut(cut) {
    return JSON.stringify(cut);
  }

  // integrations/muse-cut/card/episode.ts
  init_define_import_meta_env();

  // integrations/muse-cut/card/segments.ts
  init_define_import_meta_env();
  var MIN_SEGMENT_MS = 4e3;
  function segmentsOf(shots, minMs = MIN_SEGMENT_MS) {
    const groups = [];
    let current = [];
    let sum = 0;
    for (const shot of shots) {
      current.push(shot);
      sum += shot.ms;
      if (sum >= minMs) {
        groups.push({ shots: current, ms: sum });
        current = [];
        sum = 0;
      }
    }
    if (current.length > 0) {
      const last = groups.at(-1);
      if (last === void 0) groups.push({ shots: current, ms: sum });
      else {
        last.shots.push(...current);
        last.ms += sum;
      }
    }
    let at = 0;
    return groups.map((group) => {
      const segment = { id: `seg:${group.shots[0]?.id ?? String(at)}`, shots: group.shots, fromMs: at, ms: group.ms };
      at += group.ms;
      return segment;
    });
  }

  // integrations/muse-cut/card/episode.ts
  var FPS = 30;
  function segmentsOfEpisode(episode) {
    return segmentsOf(episode.shots ?? []);
  }
  function playedSegments(episode) {
    const video = episode.video ?? "";
    return segmentsOfEpisode(episode).map((segment) => {
      const version = episode.versions?.[segment.id];
      return version === void 0 ? { id: segment.id, fromMs: segment.fromMs, ms: segment.ms, src: video, srcFromMs: segment.fromMs } : { id: segment.id, fromMs: segment.fromMs, ms: segment.ms, src: version.src, srcFromMs: 0 };
    });
  }
  var frames = (ms) => Math.max(1, Math.round(ms * FPS / 1e3));
  function docOf(episode) {
    const cues = [...episode.cut?.cues ?? episode.cues ?? []];
    if (episode.cut !== void 0 && episode.cut.segments.length > 0) return docFromCut(episode, episode.cut, cues);
    const played = playedSegments(episode);
    const total = played.reduce((sum, segment) => sum + segment.ms, 0);
    const sources = [...new Set(played.map((segment) => segment.src))];
    const assets = sources.map((src) => ({
      id: `asset:${src}`,
      name: src.split("/").pop() ?? src,
      kind: "video",
      src,
      durationInFrames: frames(played.filter((segment) => segment.src === src).reduce((end, segment) => Math.max(end, segment.srcFromMs + segment.ms), total))
    }));
    let start = 0;
    const items = played.map((segment, index) => {
      const durationInFrames = frames(segment.ms);
      const item = {
        id: segment.id,
        track: "V1",
        kind: "video",
        name: `${String(index + 1)}`,
        src: segment.src,
        sourceAssetId: `asset:${segment.src}`,
        srcInFrame: Math.round(segment.srcFromMs * FPS / 1e3),
        durationInFrames,
        startFrame: start,
        volume: 1,
        props: { epBaseMs: episode.versions?.[segment.id] === void 0 ? 0 : segment.fromMs, segment: segment.id }
      };
      start += durationInFrames;
      return item;
    });
    return projectOf(episode, items, assets, [], cues);
  }
  function textsOf(cut) {
    if (cut?.texts !== void 0) return [...cut.texts];
    return cut?.watermark === false ? [] : [DEFAULT_WATERMARK2];
  }
  function projectOf(episode, items, assets, transitions, cues) {
    return {
      version: 3,
      assets,
      mediaFolders: [],
      activeTimelineId: "ep",
      museCues: cues,
      museTexts: textsOf(episode.cut),
      timelines: [{
        id: "ep",
        name: `\u7B2C ${String(episode.number)} \u96C6`,
        order: 0,
        fps: FPS,
        width: 1080,
        height: 1920,
        items,
        transitions,
        tracks: { V1: { kind: "video" }, A2: { kind: "audio" }, A3: { kind: "audio" } },
        trackOrder: ["V1", "A2", "A3"],
        selectedId: null
      }]
    };
  }
  function docFromCut(episode, saved, cues) {
    const sources = [...new Set(saved.segments.map((segment) => segment.src))];
    const assets = sources.map((src) => ({
      id: `asset:${src}`,
      name: src.split("/").pop() ?? src,
      kind: "video",
      src,
      durationInFrames: frames(saved.segments.filter((segment) => segment.src === src).reduce((end, segment) => Math.max(end, segment.srcOutMs), 0))
    }));
    let start = 0;
    const items = saved.segments.map((segment, index) => {
      const durationInFrames = frames(segment.ms);
      const effects = (segment.effects ?? []).filter(isEffectKind);
      const rate = typeof segment.rate === "number" && segment.rate > 0 ? segment.rate : void 0;
      const item = {
        id: segment.id,
        track: "V1",
        kind: "video",
        name: `${String(index + 1)}`,
        src: segment.src,
        sourceAssetId: `asset:${segment.src}`,
        srcInFrame: Math.round(segment.srcInMs * FPS / 1e3),
        durationInFrames,
        startFrame: start,
        volume: segment.volume,
        ...rate === void 0 ? {} : { playbackRate: rate },
        props: { epBaseMs: Math.max(0, segment.episodeFromMs - segment.srcInMs), segment: segment.segment ?? segment.id.replace(/~a$/u, ""), ...effects.length === 0 ? {} : { effects } }
      };
      start += durationInFrames;
      return item;
    });
    const sounds = (saved.sounds ?? []).map((sound) => ({
      id: sound.id,
      track: sound.kind === "bgm" ? "A3" : "A2",
      kind: "audio",
      name: sound.name,
      src: sound.src,
      sourceAssetId: `asset:${sound.src}`,
      srcInFrame: Math.round(sound.srcInMs * FPS / 1e3),
      durationInFrames: frames(sound.ms),
      startFrame: Math.round(sound.startMs * FPS / 1e3),
      volume: sound.volume,
      props: { name: sound.name }
    }));
    const ids = new Set(saved.segments.map((segment) => segment.id));
    const transitions = saved.transitions.flatMap((transition, index) => {
      const type = transition.type;
      if (!ids.has(transition.from) || !ids.has(transition.to) || !isTransitionKind(type)) return [];
      return [{
        id: `t${String(index + 1)}`,
        type,
        durationInFrames: frames(transition.ms),
        outgoingItemId: transition.from,
        incomingItemId: transition.to,
        trackId: "V1",
        direction: transition.direction
      }];
    });
    return projectOf(episode, [...items, ...sounds], assets, transitions, cues);
  }
  function reopened(episode, left) {
    if (left === void 0 || left.epoch !== (episode.epoch ?? 0)) return episode;
    return (episode.cut?.revision ?? 0) > (left.cut.revision ?? 0) ? episode : { ...episode, cut: left.cut };
  }

  // integrations/muse-cut/card/Lanes.tsx
  init_define_import_meta_env();
  var import_react2 = __toESM(require_react());
  var import_jsx_runtime = __toESM(require_jsx_runtime());
  var LANE_ICON = {
    sub: "M4 5h12M10 5v11",
    voice: "M10 3.5a2.5 2.5 0 0 1 2.5 2.5v4a2.5 2.5 0 0 1-5 0V6A2.5 2.5 0 0 1 10 3.5ZM5.5 10a4.5 4.5 0 0 0 9 0M10 14.5V17",
    sfx: "M3 10h1.5M6 7v6M9 4v12M12 7v6M15 9v2M17 10h0",
    fx: "m10 3 1.5 4.5L16 9l-4.5 1.5L10 15l-1.5-4.5L4 9l4.5-1.5Z",
    bgm: "M8 15.5V5l8-1.5V14M8 15.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM16 14a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z"
  };
  function LaneIcon({ name, color }) {
    return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("svg", { viewBox: "0 0 20 20", style: { color }, "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: LANE_ICON[name], fill: "none", stroke: "currentColor", strokeWidth: "1.6", strokeLinecap: "round", strokeLinejoin: "round" }) });
  }
  var msOf = (frames2) => frames2 * 1e3 / FPS;
  var framesOf = (ms) => Math.round(ms * FPS / 1e3);
  var STEPS = [1, 2, 5, 10, 15, 30, 60];
  var labelOf = (kind) => EFFECTS.find(([name]) => name === kind)?.[1] ?? (isTransitionKind(kind) ? TRANSITIONS[kind].label ?? kind : kind);
  var FRAME_H = 50;
  function stripStyle(strip, item, peaks) {
    const width = FRAME_H * strip.ratio;
    const offset = peaks === void 0 || peaks.durationMs <= 0 ? 0 : msOf(item.srcInFrame ?? 0) / peaks.durationMs * width;
    return { backgroundImage: `url("${strip.url}")`, backgroundSize: `${String(width)}px ${String(FRAME_H)}px`, backgroundPosition: `${String(-offset)}px 0` };
  }
  function Lanes(props) {
    const { items, transitions, selectedId, cues, totalMs, commands } = props;
    const box = (0, import_react2.useRef)(null);
    const head = (0, import_react2.useRef)(null);
    const [width, setWidth] = (0, import_react2.useState)(600);
    const [drag, setDrag] = (0, import_react2.useState)(void 0);
    const [reorderAt, setReorderAt] = (0, import_react2.useState)(void 0);
    (0, import_react2.useEffect)(() => {
      const element = box.current;
      if (element === null) return void 0;
      const observer = new ResizeObserver(() => {
        setWidth(element.clientWidth);
      });
      observer.observe(element);
      setWidth(element.clientWidth);
      return () => {
        observer.disconnect();
      };
    }, []);
    const span = Math.max(totalMs, 1e3);
    const scale = width / span;
    const x = (ms) => ms * scale;
    (0, import_react2.useEffect)(() => {
      props.bindHead((ms) => {
        if (head.current !== null) head.current.style.transform = `translateX(${String(x(ms))}px)`;
      });
      return () => {
        props.bindHead(null);
      };
    }, [scale]);
    const pictures = items.filter((item) => item.track === "V1" && item.kind === "video").toSorted((left, right) => left.startFrame - right.startFrame);
    const sfx = items.filter((item) => item.track === SOUND_TRACKS.sfx);
    const bgm = items.filter((item) => item.track === SOUND_TRACKS.bgm);
    const rows = /* @__PURE__ */ new Map();
    const ends = [];
    for (const item of sfx.toSorted((left, right) => left.startFrame - right.startFrame)) {
      const row = ends.findIndex((end2) => end2 <= item.startFrame);
      const at = row < 0 ? ends.length : row;
      ends[at] = item.startFrame + item.durationInFrames;
      rows.set(item.id, at);
    }
    const sfxRows = Math.max(1, ends.length);
    const msAt = (clientX) => {
      const rect = box.current?.getBoundingClientRect();
      return rect === void 0 ? 0 : Math.max(0, Math.min(span, (clientX - rect.left) / scale));
    };
    const begin = (event, next) => {
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      if (next.mode !== "seek") commands.beginHistoryGesture();
      setDrag(next);
    };
    const move = (event) => {
      if (drag === void 0) return;
      const deltaMs = (event.clientX - (drag.mode === "seek" ? 0 : drag.x)) / scale;
      if (drag.mode === "seek") {
        props.seek(msAt(event.clientX));
        return;
      }
      if (drag.mode === "trim-right") {
        const frames2 = Math.max(framesOf(500), drag.item.durationInFrames + framesOf(deltaMs));
        commands.setItemTiming(drag.id, { durationInFrames: frames2, ripple: true });
      } else if (drag.mode === "trim-left") {
        const rate = rateOf(drag.item);
        const cut = Math.min(drag.item.durationInFrames - framesOf(500), Math.max(-Math.floor((drag.item.srcInFrame ?? 0) / rate), framesOf(deltaMs)));
        commands.setItemTiming(drag.id, { srcInFrame: (drag.item.srcInFrame ?? 0) + Math.round(cut * rate), durationInFrames: drag.item.durationInFrames - cut, ripple: true });
      } else if (drag.mode === "slide") {
        commands.moveItem(drag.id, { startFrame: Math.max(0, drag.item.startFrame + framesOf(deltaMs)) });
      } else {
        const at = msAt(event.clientX);
        const index = pictures.findIndex((item) => at < msOf(item.startFrame + item.durationInFrames / 2));
        setReorderAt(index < 0 ? pictures.length : index);
      }
    };
    const end = () => {
      if (drag?.mode === "reorder" && reorderAt !== void 0) {
        const ids = pictures.map((item) => item.id).filter((id) => id !== drag.id);
        const from = pictures.findIndex((item) => item.id === drag.id);
        ids.splice(reorderAt > from ? reorderAt - 1 : reorderAt, 0, drag.id);
        if (ids.some((id, index) => id !== pictures[index]?.id)) commands.reorderTrackItems("V1", ids);
      }
      if (drag !== void 0 && drag.mode !== "seek") commands.endHistoryGesture();
      setDrag(void 0);
      setReorderAt(void 0);
    };
    const tick = STEPS.find((step) => x(step * 1e3) >= 56) ?? 60;
    const marks = Array.from({ length: Math.floor(span / (tick * 1e3)) + 1 }, (_, index) => index * tick);
    const waveBars = (item) => {
      const peaks = item.src === void 0 ? void 0 : props.peaksOf(item.src);
      const w = x(msOf(item.durationInFrames));
      const count = Math.max(1, Math.floor(w / 4));
      if (peaks === void 0 || peaks.peaks.length === 0) return [];
      const fromMs = msOf(item.srcInFrame ?? 0);
      const lengthMs = msOf(item.durationInFrames) * rateOf(item);
      return Array.from({ length: count }, (_, index) => {
        const at = Math.floor((fromMs + lengthMs * (index + 0.5) / count) / peaks.durationMs * peaks.peaks.length);
        return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { style: { height: `${String(Math.round(15 + 85 * (peaks.peaks[at] ?? 0)))}%` } }, index);
      });
    };
    return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ec-tl", onPointerMove: move, onPointerUp: end, onPointerCancel: end, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ec-labs", "aria-hidden": "true", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ec-lab-ruler" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ec-lab-v" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ec-lab-s", style: { height: props.texts.length === 0 ? 18 : 32 }, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(LaneIcon, { name: "sub", color: "var(--ec-sub)" }) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(LaneIcon, { name: "voice", color: "var(--ec-voice)" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ec-lab-sfx", style: { height: 16 * sfxRows }, children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(LaneIcon, { name: "sfx", color: "var(--ec-sfx)" }) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(LaneIcon, { name: "fx", color: "var(--ec-fx)" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(LaneIcon, { name: "bgm", color: "var(--ec-bgm)" })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ec-lanes", ref: box, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ec-ruler", onPointerDown: (event) => {
          props.seek(msAt(event.clientX));
          begin(event, { mode: "seek" });
        }, children: marks.map((second) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: { left: x(second * 1e3) }, children: `${String(second)}s` }, second)) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ec-lane ec-lane-v", children: [
          pictures.map((item, index) => {
            const left = x(msOf(item.startFrame)), w = x(msOf(item.durationInFrames));
            const segment = segmentOfClip(item);
            const strip = item.src === void 0 ? void 0 : props.stripOf(item.src);
            const into = index === 0 ? void 0 : transitions.find((transition) => transition.incomingItemId === item.id);
            return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_react2.default.Fragment, { children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
                "div",
                {
                  className: `ec-seg${item.id === selectedId ? " on" : ""}${drag?.mode === "reorder" && drag.id === item.id ? " lift" : ""}`,
                  style: { left, width: Math.max(2, w - 2) },
                  onPointerDown: (event) => {
                    commands.selectItem(item.id);
                    props.seek(msOf(item.startFrame));
                    begin(event, { mode: "reorder", id: item.id, x: event.clientX, at: index });
                  },
                  children: [
                    strip === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ec-strip", style: stripStyle(strip, item, props.peaksOf(item.src ?? "")) }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { className: "ec-n", children: String(index + 1) }),
                    w < 44 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ec-d", children: (msOf(item.durationInFrames) / 1e3).toFixed(1) }),
                    props.fresh.includes(segment) ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "ec-newdot" }) : null,
                    props.busy.includes(segment) ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ec-mk", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("i", { className: "ec-ring ec-spin", style: { width: 18, height: 18 } }) }) : null,
                    item.id !== selectedId ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
                      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ec-grip ec-grip-l", onPointerDown: (event) => {
                        begin(event, { mode: "trim-left", id: item.id, x: event.clientX, item });
                      } }),
                      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ec-grip ec-grip-r", onPointerDown: (event) => {
                        begin(event, { mode: "trim-right", id: item.id, x: event.clientX, item });
                      } })
                    ] })
                  ]
                }
              ),
              into === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ec-tr", style: { left }, title: labelOf(into.type), children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(LaneIcon, { name: "fx", color: "var(--ec-fx)" }) })
            ] }, item.id);
          }),
          reorderAt === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ec-drop", style: { left: reorderAt >= pictures.length ? x(totalMs) : x(msOf(pictures[reorderAt]?.startFrame ?? 0)) } })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ec-lane ec-lane-s", style: { height: props.texts.length === 0 ? 18 : 32 }, children: [
          props.texts.map((text) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
            "span",
            {
              className: "ec-blk ec-tblk",
              style: { left: x(text.startMs), width: Math.max(14, x(Math.min(text.endMs ?? totalMs, totalMs) - text.startMs) - 2) },
              onPointerDown: (event) => {
                event.stopPropagation();
                props.seek(text.startMs);
                props.pickCue(text.id);
              },
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { children: props.labels.watermark }),
                text.text
              ]
            },
            text.id
          )),
          cues.map((cue, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "span",
            {
              className: "ec-blk",
              style: { left: x(cue.startMs), width: Math.max(2, x(cue.endMs - cue.startMs) - 2) },
              onPointerDown: (event) => {
                event.stopPropagation();
                props.seek(cue.startMs);
                props.pickCue(cue.cue);
              },
              children: cue.text
            },
            `${cue.cue}:${String(index)}`
          ))
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ec-lane ec-lane-o", children: pictures.map((item) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ec-blk", style: { left: x(msOf(item.startFrame)), width: Math.max(2, x(msOf(item.durationInFrames)) - 2) }, children: waveBars(item) }, item.id)) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ec-lane ec-lane-e", style: { height: 16 * sfxRows }, children: sfx.map((item) => {
          const name = item.props?.["name"];
          return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
            "span",
            {
              className: `ec-blk${item.id === selectedId ? " on" : ""}`,
              style: { left: x(msOf(item.startFrame)), width: Math.max(14, x(msOf(item.durationInFrames)) - 2), top: 2 + 16 * (rows.get(item.id) ?? 0) },
              onPointerDown: (event) => {
                commands.selectItem(item.id);
                begin(event, { mode: "slide", id: item.id, x: event.clientX, item });
              },
              children: [
                typeof name === "string" ? name : "",
                item.id !== selectedId ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "ec-x", "aria-label": props.labels.remove, onPointerDown: (event) => {
                  event.stopPropagation();
                }, onClick: () => {
                  commands.removeItem(item.id);
                }, children: "\xD7" })
              ]
            },
            item.id
          );
        }) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ec-lane ec-lane-f", children: pictures.flatMap((item, index) => {
          const into = index === 0 ? void 0 : transitions.find((transition) => transition.incomingItemId === item.id);
          const effects = [...into === void 0 ? [] : [into.type], ...effectsOf(item.props), ...rateOf(item) === 1 ? [] : [rateOf(item) < 1 ? "slow" : "fast"]];
          if (effects.length === 0) return [];
          return [/* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "span",
            {
              className: "ec-blk",
              style: { left: x(msOf(item.startFrame)), width: Math.max(14, x(msOf(item.durationInFrames)) - 2) },
              onPointerDown: (event) => {
                event.stopPropagation();
                commands.selectItem(item.id);
              },
              children: effects.map(labelOf).join(" \xB7 ")
            },
            item.id
          )];
        }) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ec-lane ec-lane-b", children: bgm.map((item) => {
          const name = item.props?.["name"];
          return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
            "span",
            {
              className: `ec-blk${item.id === selectedId ? " on" : ""}`,
              style: { left: x(msOf(item.startFrame)), width: Math.max(14, x(msOf(item.durationInFrames)) - 2) },
              onPointerDown: (event) => {
                event.stopPropagation();
                commands.selectItem(item.id);
              },
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("b", { className: "ec-tn", children: typeof name === "string" ? name : "" }),
                item.id !== selectedId ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "ec-x", "aria-label": props.labels.remove, onPointerDown: (event) => {
                  event.stopPropagation();
                }, onClick: () => {
                  commands.removeItem(item.id);
                }, children: "\xD7" })
              ]
            },
            item.id
          );
        }) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ec-head", ref: head })
      ] })
    ] });
  }

  // integrations/muse-cut/card/player.ts
  init_define_import_meta_env();
  function makeVideo() {
    const video = document.createElement("video");
    video.playsInline = true;
    video.preload = "auto";
    video.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:cover;background:#000";
    return video;
  }
  var SequencePlayer = class {
    /** The element that holds the picture; the timeline listens on it for media events. */
    node = document.createElement("div");
    #main = makeVideo();
    #next = makeVideo();
    #listeners = /* @__PURE__ */ new Map();
    #segments = [];
    #index = 0;
    #ms = 0;
    #playing = false;
    #request = 0;
    /** The seam being played over, when a transition is on. */
    #over;
    /** A freeze holding its frame: the timeline time and the wall clock when the hold began. */
    #hold;
    constructor() {
      for (const video of [this.#main, this.#next]) {
        video.addEventListener("loadedmetadata", () => {
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            for (const listener of [...this.#listeners.get("resize") ?? []]) listener({ detail: { frame: this.getCurrentFrame(), width: video.videoWidth, height: video.videoHeight } });
          }
        });
      }
      this.node.style.cssText = "position:absolute;inset:0;overflow:hidden;background:#000";
      this.#next.style.display = "none";
      this.node.append(this.#main, this.#next);
    }
    /**
     * Replace the segments to play. The place in the episode stays.
     * @param segments - The segments, with the file, the start of each and the transition into it.
     */
    setSegments(segments) {
      this.#segments = segments;
      this.#endOver();
      this.#show(this.#segmentAt(this.#ms), this.#ms);
    }
    #segmentAt(ms) {
      let found = 0;
      this.#segments.forEach((segment, index) => {
        if (segment.fromMs <= ms) found = index;
      });
      return found;
    }
    #load(video, src, at) {
      if (video.dataset["src"] !== src) {
        video.dataset["src"] = src;
        video.src = src;
      }
      if (video.readyState >= 1) video.currentTime = at;
      else video.addEventListener("loadedmetadata", () => {
        video.currentTime = at;
      }, { once: true });
    }
    #show(index, ms) {
      const segment = this.#segments[index];
      if (segment === void 0) return;
      this.#index = index;
      this.#hold = void 0;
      const rate = segment.rate ?? 1;
      this.#main.playbackRate = rate;
      this.#load(this.#main, segment.src, (segment.srcFromMs + Math.max(0, Math.min(ms, freezeAt(segment)) - segment.fromMs) * rate) / 1e3);
    }
    #emit(type) {
      const event = { detail: { frame: this.getCurrentFrame() } };
      for (const listener of [...this.#listeners.get(type) ?? []]) listener(event);
    }
    /**
     * Go to a frame of the episode.
     * @param frame - The frame, at 30 per second.
     */
    seekTo(frame) {
      this.#endOver();
      this.#hold = void 0;
      this.#ms = Math.max(0, frame * 1e3 / FPS);
      this.#show(this.#segmentAt(this.#ms), this.#ms);
      this.#emit("frameupdate");
    }
    /** The frame the preview shows. */
    getCurrentFrame() {
      return Math.round(this.#ms * FPS / 1e3);
    }
    /** Whether the preview is playing. */
    isPlaying() {
      return this.#playing;
    }
    /** The element the timeline listens on. */
    getContainerNode() {
      return this.node;
    }
    /** Start playing, from the start when the end was reached. */
    play() {
      const last = this.#segments.at(-1);
      if (last !== void 0 && this.#ms >= last.fromMs + last.ms - 50) this.seekTo(0);
      this.#playing = true;
      if (this.#hold === void 0) void this.#main.play().catch(() => void 0);
      else this.#hold = { ms: this.#ms, wall: performance.now() };
      this.#emit("play");
      this.#request = requestAnimationFrame(() => {
        this.#tick();
      });
    }
    /** Stop playing and stay where it is. */
    pause() {
      if (!this.#playing) return;
      this.#playing = false;
      cancelAnimationFrame(this.#request);
      this.#main.pause();
      this.#next.pause();
      this.#emit("pause");
    }
    /** Play, or pause when it is playing. */
    toggle() {
      if (this.#playing) this.pause();
      else this.play();
    }
    #endOver() {
      this.#over = void 0;
      this.#next.pause();
      this.#next.style.display = "none";
      for (const video of [this.#main, this.#next]) {
        video.style.cssText = video.style.cssText.replace(/(?:opacity|clip-path|transform):[^;]*;?/gu, "");
        video.volume = 1;
      }
      this.node.style.background = "#000";
    }
    #startOver(toIndex, start, ms, xfade) {
      const incoming = this.#segments[toIndex];
      if (incoming === void 0) return;
      this.#over = { to: toIndex, start, ms, xfade };
      const back = Math.max(0, incoming.srcFromMs - ms / 2);
      this.#load(this.#next, incoming.src, back / 1e3);
      this.#next.style.display = "";
      const lead = ms / 2 - incoming.srcFromMs;
      if (lead > 0) setTimeout(() => {
        if (this.#over?.to === toIndex) void this.#next.play().catch(() => void 0);
      }, lead);
      else void this.#next.play().catch(() => void 0);
    }
    #applyOver(over, ms) {
      const progress = (ms - over.start) / over.ms;
      const look = lookAt(over.xfade, progress);
      const apply = (video, style) => {
        video.style.opacity = style["opacity"] ?? "1";
        video.style.clipPath = style["clipPath"] ?? "";
        video.style.transform = style["transform"] ?? "";
      };
      apply(this.#main, look.outgoing);
      apply(this.#next, look.incoming);
      this.#main.volume = Math.min(1, Math.max(0, 1 - progress));
      this.#next.volume = Math.min(1, Math.max(0, progress));
      if (look.backdrop !== void 0) this.node.style.background = look.backdrop;
    }
    #finishOver() {
      const over = this.#over;
      if (over === void 0) return;
      const spare = this.#main;
      this.#main = this.#next;
      this.#next = spare;
      this.#index = over.to;
      this.#endOver();
    }
    #tick() {
      if (!this.#playing) return;
      const segment = this.#segments[this.#index];
      if (segment !== void 0 && this.#hold === void 0 && this.#over === void 0 && segment.effects?.includes("freeze") === true) {
        const at = segment.fromMs + (this.#main.currentTime * 1e3 - segment.srcFromMs) / (segment.rate ?? 1);
        if (at >= freezeAt(segment)) {
          this.#main.pause();
          this.#hold = { ms: at, wall: performance.now() };
        }
      }
      if (segment !== void 0) {
        const ms = this.#hold === void 0 ? segment.fromMs + (this.#main.currentTime * 1e3 - segment.srcFromMs) / (segment.rate ?? 1) : this.#hold.ms + performance.now() - this.#hold.wall;
        const next = this.#segments[this.#index + 1];
        const wanted = next?.transition;
        if (this.#over !== void 0) {
          this.#ms = Math.max(0, ms);
          this.#applyOver(this.#over, this.#ms);
          if (this.#ms >= this.#over.start + this.#over.ms) this.#finishOver();
        } else if (next !== void 0 && wanted !== void 0 && ms >= next.fromMs - wanted.ms / 2) {
          this.#startOver(this.#index + 1, next.fromMs - wanted.ms / 2, wanted.ms, wanted.xfade);
          this.#ms = Math.max(0, ms);
        } else if (ms >= segment.fromMs + segment.ms - 30) {
          if (next === void 0) {
            this.#ms = segment.fromMs + segment.ms;
            this.#playing = false;
            this.#main.pause();
            this.#emit("frameupdate");
            this.#emit("ended");
            return;
          }
          this.#ms = next.fromMs;
          const goesOn = this.#hold === void 0 && next.src === segment.src && (next.rate ?? 1) === (segment.rate ?? 1) && next.effects === void 0 && Math.abs(next.srcFromMs - (segment.srcFromMs + segment.ms * (segment.rate ?? 1))) < 1;
          if (goesOn) this.#index += 1;
          else {
            this.#show(this.#index + 1, next.fromMs);
            void this.#main.play().catch(() => void 0);
          }
        } else this.#ms = Math.max(0, ms);
      }
      this.#emit("frameupdate");
      this.#request = requestAnimationFrame(() => {
        this.#tick();
      });
    }
    /**
     * Listen to the player's events.
     * @param type - `frameupdate`, `play`, `pause` or `ended`.
     * @param listener - Called with the current frame in `detail.frame`.
     */
    addEventListener(type, listener) {
      const set = this.#listeners.get(type) ?? /* @__PURE__ */ new Set();
      set.add(listener);
      this.#listeners.set(type, set);
    }
    /**
     * Stop listening.
     * @param type - The event type.
     * @param listener - The listener that was added.
     */
    removeEventListener(type, listener) {
      this.#listeners.get(type)?.delete(listener);
    }
    /** Stop and let go of the videos. */
    destroy() {
      this.pause();
      for (const video of [this.#main, this.#next]) {
        video.removeAttribute("src");
        video.load();
      }
      this.node.remove();
    }
  };
  function freezeAt(segment) {
    return segment.effects?.includes("freeze") === true ? segment.fromMs + Math.max(0, segment.ms - FREEZE_MS) : segment.fromMs + segment.ms;
  }

  // integrations/muse-cut/card/sound-mix.ts
  init_define_import_meta_env();
  var DRIFT_MS = 250;
  var SoundMix = class {
    #elements = /* @__PURE__ */ new Map();
    #clips = [];
    /**
     * Replace the clips; elements of clips that are gone are stopped and dropped.
     * @param clips - Every clip of both tracks.
     */
    setClips(clips) {
      this.#clips = clips;
      const ids = new Set(clips.map((clip) => clip.id));
      for (const [id, element] of this.#elements) {
        if (ids.has(id)) continue;
        element.pause();
        element.removeAttribute("src");
        this.#elements.delete(id);
      }
    }
    /**
     * Follow the picture: clips under the playhead play from the right place, the others are paused.
     * @param ms - The time of the picture on the timeline.
     * @param playing - Whether the picture plays.
     */
    follow(ms, playing) {
      for (const clip of this.#clips) {
        const inside = ms >= clip.startMs && ms < clip.startMs + clip.ms;
        const element = this.#elements.get(clip.id);
        if (!inside || !playing) {
          element?.pause();
          continue;
        }
        const audio = element ?? this.#create(clip);
        if (audio.dataset["src"] !== clip.src) {
          audio.dataset["src"] = clip.src;
          audio.src = clip.src;
        }
        audio.volume = Math.min(1, Math.max(0, clip.volume));
        const wanted = (clip.srcInMs + ms - clip.startMs) / 1e3;
        if (Math.abs(audio.currentTime - wanted) * 1e3 > DRIFT_MS) audio.currentTime = wanted;
        if (audio.paused) void audio.play().catch(() => void 0);
      }
    }
    /** Stop every clip. */
    pause() {
      for (const element of this.#elements.values()) element.pause();
    }
    /** Stop and release every element. */
    destroy() {
      for (const element of this.#elements.values()) {
        element.pause();
        element.removeAttribute("src");
        element.load();
      }
      this.#elements.clear();
    }
    #create(clip) {
      const audio = new Audio();
      audio.preload = "auto";
      this.#elements.set(clip.id, audio);
      return audio;
    }
  };

  // integrations/muse-cut/card/Card.tsx
  var import_jsx_runtime2 = __toESM(require_jsx_runtime());
  var reasonOf = (error) => typeof error === "object" && error !== null && "message" in error && typeof error.message === "string" ? error.message : String(error);
  var yuan = (fen) => `\xA5${(fen / 100).toFixed(fen % 100 === 0 ? 0 : 1)}`;
  var clock = (ms) => `${String(Math.floor(ms / 6e4))}:${(ms % 6e4 / 1e3).toFixed(1).padStart(4, "0")}`;
  var seconds = (ms) => (ms / 1e3).toFixed(1);
  var parseSeconds = (text) => {
    const value = Number(text.trim().replace(/^0*:/u, ""));
    return text.trim() !== "" && Number.isFinite(value) && value >= 0 ? Math.round(value * 1e3) : void 0;
  };
  var msOf2 = (frames2) => frames2 * 1e3 / FPS;
  var framesOf2 = (ms) => Math.round(ms * FPS / 1e3);
  var ICONS = {
    check: "m4.5 10.5 3.6 3.5 7.4-8",
    play: "M7 4.8v10.4a.6.6 0 0 0 .9.5l8-5.2a.6.6 0 0 0 0-1L7.9 4.3a.6.6 0 0 0-.9.5Z",
    pause: "M7 4.5v11M13 4.5v11",
    export: "M10 3.5v9M6.5 7 10 3.5 13.5 7M4 12.5V15a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 16 15v-2.5",
    chevron: "m6 8 4 4 4-4",
    film: "M4.5 4h11a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM7 4v12M13 4v12M3.5 8H7M3.5 12H7M13 8h3.5M13 12h3.5",
    draft: "M4.5 5.5h11M4.5 10h11M4.5 14.5H11",
    regenerate: "M16 10a6 6 0 1 1-1.8-4.3M16 4v3.7h-3.7",
    open: "M8.5 4.5H5a1 1 0 0 0-1 1V15a1 1 0 0 0 1 1h9.5a1 1 0 0 0 1-1v-3.5M11.5 4H16v4.5M16 4l-7 7",
    folder: "M3.5 6A1.5 1.5 0 0 1 5 4.5h3l1.5 1.8H15a1.5 1.5 0 0 1 1.5 1.5V14a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 14Z",
    close: "M5.5 5.5l9 9M14.5 5.5l-9 9",
    undo: "M7.5 6.5 4 10l3.5 3.5M4 10h8a4 4 0 0 1 0 8h-1",
    redo: "M12.5 6.5 16 10l-3.5 3.5M16 10H8a4 4 0 0 0 0 8h1",
    quote: "M5 13.5c0-3 1-5 3-6.5M5 13.5h2.5V11H5M11.5 13.5c0-3 1-5 3-6.5M11.5 13.5H14V11h-2.5",
    split: "M10 3v14M6.5 7 4 10l2.5 3M13.5 7l2.5 3-2.5 3",
    trash: "M4.5 6h11M8 6V4.5h4V6M6 6l.7 9.5h6.6L14 6",
    music: "M8 15.5V5l8-1.5V14M8 15.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM16 14a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z",
    sfx: "M3 10h1.5M6 7v6M9 4v12M12 7v6M15 9v2",
    fx: "m10 3 1.5 4.5L16 9l-4.5 1.5L10 15l-1.5-4.5L4 9l4.5-1.5Z",
    text: "M4 5h12M10 5v11",
    voice: "M10 3.5a2.5 2.5 0 0 1 2.5 2.5v4a2.5 2.5 0 0 1-5 0V6A2.5 2.5 0 0 1 10 3.5ZM5.5 10a4.5 4.5 0 0 0 9 0M10 14.5V17",
    plus: "M10 5v10M5 10h10"
  };
  function Glyph({ name }) {
    return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("svg", { className: "ec-g", viewBox: "0 0 20 20", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("path", { d: ICONS[name] }) });
  }
  function Ring({ percent: percent2, size = 16 }) {
    return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("i", { className: "ec-ring", style: { "--p": percent2, width: size, height: size } });
  }
  var PLACES = [
    ["Bottom right", 1025 / 1080, 1810 / 1920],
    ["Bottom left", 0.32, 1810 / 1920],
    ["Top right", 1025 / 1080, 0.08],
    ["Top left", 0.32, 0.08]
  ];
  var SIZES = [["Small", 32], ["Medium", 44], ["Large", 60]];
  var SPEAKER_COLORS = ["var(--ec-voice)", "var(--ec-voice2)", "var(--ec-sub)", "var(--ec-bgm)", "var(--ec-fx)"];
  function ExportMenu({ t, draft, busy, onPick }) {
    const [open, setOpen] = (0, import_react3.useState)(false);
    const box = (0, import_react3.useRef)(null);
    (0, import_react3.useEffect)(() => {
      if (!open) return void 0;
      const away = (event) => {
        if (box.current !== null && !box.current.contains(event.target)) setOpen(false);
      };
      const key = (event) => {
        if (event.key === "Escape") {
          setOpen(false);
          box.current?.querySelector("button")?.focus();
        }
      };
      box.current?.ownerDocument.addEventListener("pointerdown", away);
      box.current?.ownerDocument.addEventListener("keydown", key);
      box.current?.querySelector("[role=menuitem]")?.focus();
      return () => {
        box.current?.ownerDocument.removeEventListener("pointerdown", away);
        box.current?.ownerDocument.removeEventListener("keydown", key);
      };
    }, [open]);
    const pick = (kind) => {
      setOpen(false);
      onPick(kind);
    };
    return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-menuwrap", ref: box, children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
        "button",
        {
          type: "button",
          className: "ec-btn ec-export",
          "aria-haspopup": draft ? "menu" : void 0,
          "aria-expanded": draft ? open : void 0,
          disabled: busy,
          onClick: () => {
            if (draft) setOpen((value) => !value);
            else onPick("video");
          },
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "export" }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: t("Export") })
          ]
        }
      ),
      !open ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-menu", role: "menu", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("button", { type: "button", role: "menuitem", onClick: () => {
          pick("video");
        }, children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "film" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: t("Export video") })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("button", { type: "button", role: "menuitem", onClick: () => {
          pick("draft");
        }, children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "draft" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: t("Export \u526A\u6620 draft") })
        ] })
      ] })
    ] });
  }
  function ExportResult({ t, state, setting, host, onClose }) {
    if (state.status === "running") {
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-result ec-running", role: "status", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Ring, { percent: 35, size: 14 }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: t(state.kind === "video" ? "Exporting\u2026" : "Making the draft\u2026") })
      ] });
    }
    if (state.status === "failed") {
      return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-result ec-failed", role: "alert", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ec-result-text", title: state.message, children: state.message }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "ec-icon", "aria-label": t("Close"), title: t("Close"), onClick: onClose, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "close" }) })
      ] });
    }
    const canOpen = setting.canOpen === true && host.open !== void 0;
    const reveal = setting.fileManager === "finder" ? t("Show in Finder") : t("Show in folder");
    return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-result", role: "status", children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ec-result-icon", children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: state.kind === "video" ? "film" : "draft" }) }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "ec-result-text", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("b", { title: state.name, children: state.name }),
        state.notes.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("small", { title: state.notes.join("\n"), children: state.notes.join("\uFF1B") })
      ] }),
      !canOpen ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_jsx_runtime2.Fragment, { children: [
        state.kind !== "video" ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("button", { type: "button", className: "ec-btn ec-quiet", onClick: () => {
          host.open?.(state.path, "open");
        }, children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "open" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: t("Open") })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("button", { type: "button", className: "ec-btn ec-quiet", onClick: () => {
          host.open?.(state.path, "reveal");
        }, children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "folder" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: reveal })
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "ec-icon", "aria-label": t("Close"), title: t("Close"), onClick: onClose, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "close" }) })
    ] });
  }
  function Head({ t, episodes, current, onPick, total, children }) {
    return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-headbar", children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("nav", { className: "ec-eps", "aria-label": t("Episodes"), children: episodes.map((item) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
        "button",
        {
          type: "button",
          className: `ec-ep${item.number === current ? " on" : ""}${item.state === "done" ? "" : " wait"}`,
          "aria-current": item.number === current ? "true" : void 0,
          title: t("Episode {n}", { n: item.number }),
          onClick: () => {
            onPick(item.number);
          },
          children: [
            String(item.number),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ec-st", children: item.state === "done" ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("i", { className: "ec-ok" }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Ring, { percent: item.progress ?? 0, size: 9 }) })
          ]
        },
        item.number
      )) }),
      total === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ec-dur", children: clock(total) }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ec-gap" }),
      children
    ] });
  }
  function Pick({ t, tab, setTab, tabs, host, at, chosenIndex, chosen, into, canTransition, music, voice, onMusicVolume, onVoiceVolume, onMusic, onEffect, onSpeed, onTransition }) {
    const [entries, setEntries] = (0, import_react3.useState)({});
    const [pending, setPending] = (0, import_react3.useState)(void 0);
    const [hearing, setHearing] = (0, import_react3.useState)(void 0);
    const [failed, setFailed] = (0, import_react3.useState)(void 0);
    const [attempt, setAttempt] = (0, import_react3.useState)(0);
    (0, import_react3.useEffect)(() => {
      if (tab !== "bgm" && tab !== "sfx" || Array.isArray(entries[tab]) || host.library === void 0) return;
      const kind = tab;
      void host.library(kind).then((list2) => {
        setEntries((current) => ({ ...current, [kind]: list2 }));
      }, (error) => {
        setEntries((current) => ({ ...current, [kind]: t("The library could not be read: {reason}", { reason: reasonOf(error) }) }));
      });
    }, [tab, attempt]);
    (0, import_react3.useEffect)(() => () => {
      hearing?.audio.pause();
    }, [hearing]);
    const listen = (kind, entry) => {
      if (hearing?.id === entry.id) {
        hearing.audio.pause();
        setHearing(void 0);
        return;
      }
      hearing?.audio.pause();
      void host.fetchSound?.(kind, entry.id).then((sound) => {
        const audio = new Audio(sound.src);
        audio.addEventListener("ended", () => {
          setHearing((current) => current?.audio === audio ? void 0 : current);
        });
        void audio.play().catch(() => void 0);
        setHearing({ id: entry.id, audio });
      });
    };
    const use = (kind, entry) => {
      setPending(entry.id);
      setFailed(void 0);
      void onMusic(kind, entry).catch((error) => {
        setFailed(t("{name} could not be added: {reason}", { name: entry.name, reason: reasonOf(error) }));
      }).finally(() => {
        setPending(void 0);
      });
    };
    const list = tab === "fx" ? void 0 : entries[tab];
    const target = tab === "bgm" ? t("From {s}s on", { s: seconds(at) }) : tab === "sfx" ? t("At {s}s", { s: seconds(at) }) : chosenIndex < 0 ? t("Pick a segment first") : t("To segment {n}", { n: chosenIndex + 1 });
    const groups = tab === "sfx" && Array.isArray(list) ? [...new Set(list.map((entry) => entry.tags[0] ?? ""))] : [];
    return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-panel ec-left", children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ec-tabs", role: "tablist", children: tabs.map((name) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("button", { type: "button", role: "tab", "aria-selected": tab === name, className: `ec-t-${name}${tab === name ? " on" : ""}`, onClick: () => {
        setTab(name);
      }, children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: name === "bgm" ? "music" : name }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: t(name === "bgm" ? "Music" : name === "sfx" ? "Sound effects" : "Effects") })
      ] }, name)) }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: `ec-plist ec-p-${tab}`, children: [
        typeof list === "string" ? /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("button", { type: "button", className: "ec-empty", role: "alert", onClick: () => {
          setAttempt((value) => value + 1);
        }, children: [
          list,
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("b", { children: t("Try again") })
        ] }) : null,
        tab === "bgm" && Array.isArray(list) ? list.map((entry) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: `ec-row${pending === entry.id ? " on" : ""}`, children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "ec-pv", "aria-label": hearing?.id === entry.id ? t("Pause") : t("Listen"), onClick: () => {
            listen("bgm", entry);
          }, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: hearing?.id === entry.id ? "pause" : "play" }) }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "ec-nm", title: entry.name, onClick: () => {
            use("bgm", entry);
          }, children: entry.name }),
          entry.ms === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ec-ln", children: clock(entry.ms).replace(/\.\d$/u, "") }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "ec-use", "aria-label": t("Use"), onClick: () => {
            use("bgm", entry);
          }, children: pending === entry.id ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Ring, { percent: 40, size: 12 }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "plus" }) })
        ] }, entry.id)) : null,
        tab === "sfx" && Array.isArray(list) ? groups.map((group) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_react3.default.Fragment, { children: [
          group === "" ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ec-grp", children: group }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ec-chips", children: list.filter((entry) => (entry.tags[0] ?? "") === group).map((entry) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
            "button",
            {
              type: "button",
              className: `ec-chipb${pending === entry.id ? " flash" : ""}`,
              title: entry.name,
              onClick: () => {
                use("sfx", entry);
              },
              onContextMenu: (event) => {
                event.preventDefault();
                listen("sfx", entry);
              },
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("i", {}),
                entry.name
              ]
            },
            entry.id
          )) })
        ] }, group)) : null,
        tab !== "fx" ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_jsx_runtime2.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ec-grp", children: t("Transitions") }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ec-chips", children: offeredTransitions().map(([type, label]) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
            "button",
            {
              type: "button",
              disabled: !canTransition,
              "aria-pressed": into === type,
              className: `ec-chipb${into === type ? " flash" : ""}`,
              onClick: () => {
                onTransition(into === type ? "" : type);
              },
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("i", {}),
                label
              ]
            },
            type
          )) }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ec-grp", children: t("Picture") }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ec-chips", children: EFFECTS.map(([kind, label]) => {
            const on = chosen !== void 0 && (isEffectKind(kind) ? chosen.effects.includes(kind) : chosen.speed === kind);
            return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
              "button",
              {
                type: "button",
                disabled: chosen === void 0,
                "aria-pressed": on,
                className: `ec-chipb${on ? " flash" : ""}`,
                onClick: () => {
                  if (isEffectKind(kind)) onEffect(kind);
                  else onSpeed(kind);
                },
                children: [
                  /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("i", {}),
                  label
                ]
              },
              kind
            );
          }) })
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: `ec-target${failed === void 0 ? "" : " ec-failed-line"}`, role: failed === void 0 ? void 0 : "alert", children: failed ?? target }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-mix", children: [
        tabs.includes("bgm") ? /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("label", { className: "ec-mixr ec-mix-bgm", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "music" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            "input",
            {
              type: "range",
              min: 0,
              max: 100,
              value: Math.round(music * 100),
              "aria-label": t("Music volume"),
              onChange: (event) => {
                onMusicVolume(Number(event.target.value) / 100);
              }
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: String(Math.round(music * 100)) })
        ] }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("label", { className: "ec-mixr ec-mix-voice", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "voice" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            "input",
            {
              type: "range",
              min: 0,
              max: 100,
              value: Math.round(voice * 100),
              "aria-label": t("Original sound volume"),
              onChange: (event) => {
                onVoiceVolume(Number(event.target.value) / 100);
              }
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: String(Math.round(voice * 100)) })
        ] })
      ] })
    ] });
  }
  function Edit({ episodes, episode, host, onCut, onPick, setting, t }) {
    const editor = useEditor((0, import_react3.useMemo)(() => docOf(episode), []));
    const commands = editor.commands;
    const player = (0, import_react3.useMemo)(() => new SequencePlayer(), []);
    const mix = (0, import_react3.useMemo)(() => new SoundMix(), []);
    const stage = (0, import_react3.useRef)(null);
    const line = (0, import_react3.useRef)(null);
    const time = (0, import_react3.useRef)(null);
    const tag = (0, import_react3.useRef)(null);
    const moveHead = (0, import_react3.useRef)(null);
    const [playing, setPlaying] = (0, import_react3.useState)(false);
    const [aspect, setAspect] = (0, import_react3.useState)(9 / 16);
    const [now, setNow] = (0, import_react3.useState)(0);
    const [hidden, setHidden] = (0, import_react3.useState)(void 0);
    const tabs = [...(setting.library ?? []).filter((kind) => kind === "bgm" || kind === "sfx"), "fx"];
    const [tab, setTab] = (0, import_react3.useState)(tabs[0] ?? "fx");
    const [narrow, setNarrow] = (0, import_react3.useState)("sub");
    const [picked, setPicked] = (0, import_react3.useState)(void 0);
    const [peaks, setPeaks] = (0, import_react3.useState)({});
    const [strips, setStrips] = (0, import_react3.useState)({});
    const state = editor.state;
    const cues = editor.doc.museCues ?? [];
    const stateRef = (0, import_react3.useRef)(state);
    stateRef.current = state;
    const placed = (0, import_react3.useMemo)(() => placeCues(cues, state), [cues, state.items]);
    const texts = editor.doc.museTexts ?? [];
    const cut = (0, import_react3.useMemo)(() => cutOf(episode.number, state, cues, { texts }), [state, cues, texts]);
    const played = (0, import_react3.useMemo)(() => playedOf(state), [state.items, state.transitions]);
    (0, import_react3.useEffect)(() => {
      stage.current?.prepend(player.node);
      return () => {
        player.destroy();
        mix.destroy();
      };
    }, []);
    (0, import_react3.useEffect)(() => {
      const on = () => {
        setPlaying(true);
      };
      const off = () => {
        setPlaying(false);
        mix.pause();
      };
      const size = (event) => {
        const { width, height } = event.detail;
        if (width !== void 0 && height !== void 0) setAspect(width / height);
      };
      player.addEventListener("play", on);
      player.addEventListener("pause", off);
      player.addEventListener("ended", off);
      player.addEventListener("resize", size);
      return () => {
        player.removeEventListener("play", on);
        player.removeEventListener("pause", off);
        player.removeEventListener("ended", off);
        player.removeEventListener("resize", size);
      };
    }, []);
    (0, import_react3.useEffect)(() => {
      const card = stage.current?.closest(".ec");
      if (!(card instanceof HTMLElement)) return void 0;
      const onKey = (event) => {
        const target = event.target;
        const typing = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/u.test(target.tagName));
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && !typing) {
          event.preventDefault();
          if (event.shiftKey) commands.redo();
          else commands.undo();
          return;
        }
        if (event.code !== "Space" || typing || target instanceof HTMLElement && target.tagName === "BUTTON") return;
        event.preventDefault();
        player.toggle();
      };
      card.addEventListener("keydown", onKey);
      return () => {
        card.removeEventListener("keydown", onKey);
      };
    }, []);
    (0, import_react3.useEffect)(() => {
      player.setSegments(played);
    }, [played]);
    (0, import_react3.useEffect)(() => {
      const url = host.soundUrl;
      mix.setClips(url === void 0 ? [] : soundsOf(state).map((sound) => ({ ...sound, src: url(sound.src) })));
    }, [state.items]);
    (0, import_react3.useEffect)(() => {
      const preview = window.museClipPreview;
      if (preview === void 0) return;
      for (const src of new Set(pictureItems(state).map((item) => item.src ?? ""))) {
        if (src === "" || !preview.previewable(src) || peaks[src] !== void 0) continue;
        void fetch(preview.waveform(src), { credentials: "same-origin" }).then(async (response) => response.ok ? await response.json() : void 0).then((found) => {
          if (found !== void 0) setPeaks((current2) => ({ ...current2, [src]: { peaks: found.peaks, durationMs: found.durationMs } }));
        }, () => void 0);
        const image = new Image();
        image.onload = () => {
          setStrips((current2) => ({ ...current2, [src]: { url: image.src, ratio: image.naturalWidth / Math.max(1, image.naturalHeight) } }));
        };
        image.src = preview.filmstrip(src);
      }
    }, [state.items]);
    (0, import_react3.useEffect)(() => {
      const show = (event) => {
        const timelineMs = event.detail.frame * 1e3 / FPS;
        const ms = closedAt(stateRef.current, timelineMs);
        const hit = placed.find((cue) => ms >= cue.startMs && ms < cue.endMs);
        if (line.current !== null) line.current.textContent = hit?.text ?? "";
        if (time.current !== null) time.current.textContent = clock(ms);
        moveHead.current?.(timelineMs);
        const segment = played.find((item) => timelineMs >= item.fromMs && timelineMs < item.fromMs + item.ms);
        const effects = (segment?.effects ?? []).filter(isEffectKind);
        const look = previewLook(effects);
        player.node.style.filter = look.filter;
        player.node.classList.toggle("ec-shake", look.shake);
        stage.current?.classList.toggle("ec-vig", look.vignette);
        const speed = speedOf(segment?.rate);
        const names = [...effects, ...speed === void 0 ? [] : [speed]].map((kind) => EFFECTS.find(([name]) => name === kind)?.[1] ?? "");
        if (tag.current !== null) {
          tag.current.textContent = names.join(" \xB7 ");
          tag.current.hidden = names.length === 0;
        }
        for (const mark of stage.current?.querySelectorAll("[data-text]") ?? []) {
          const to = mark.dataset["to"];
          mark.hidden = ms < Number(mark.dataset["from"]) || to !== void 0 && to !== "" && ms >= Number(to);
        }
        mix.follow(timelineMs, player.isPlaying());
        setNow((previous) => Math.abs(previous - timelineMs) >= 100 ? timelineMs : previous);
      };
      player.addEventListener("frameupdate", show);
      show({ detail: { frame: player.getCurrentFrame() } });
      return () => {
        player.removeEventListener("frameupdate", show);
      };
    }, [placed, played, texts]);
    const unsaved = (0, import_react3.useRef)(void 0);
    const savedKey = (0, import_react3.useRef)(void 0);
    (0, import_react3.useEffect)(() => {
      onCut(cut);
      const key = keyOfCut(cut);
      const step = saveStep(savedKey.current, key);
      if (step === "seed") {
        savedKey.current = key;
        return void 0;
      }
      if (step === "skip") {
        unsaved.current = void 0;
        return void 0;
      }
      unsaved.current = cut;
      const timer = setTimeout(() => {
        unsaved.current = void 0;
        savedKey.current = key;
        host.save?.(cut);
      }, 300);
      return () => {
        clearTimeout(timer);
      };
    }, [cut]);
    (0, import_react3.useEffect)(() => () => {
      if (unsaved.current !== void 0) host.save?.(unsaved.current);
    }, []);
    const applied = (0, import_react3.useRef)(/* @__PURE__ */ new Set());
    (0, import_react3.useEffect)(() => {
      for (const [segment, version] of Object.entries(episode.versions ?? {})) {
        const key = `${segment}=${version.src}`;
        if (applied.current.has(key)) continue;
        applied.current.add(key);
        const fromMs = segmentsOfEpisode(episode).find((item) => item.id === segment)?.fromMs ?? 0;
        for (const placement of versionPlacements(state.items, { id: segment, fromMs, src: version.src, ms: version.ms }, FPS)) {
          const kind = state.items.find((item) => item.id === placement.id)?.kind ?? "video";
          commands.relinkTimelineItem(placement.id, { src: placement.src, name: placement.src.split("/").pop() ?? placement.src, kind, durationInFrames: placement.sourceFrames });
          commands.updateItemProps(placement.id, { epBaseMs: placement.epBaseMs });
          commands.setItemTiming(placement.id, { srcInFrame: placement.srcInFrame, durationInFrames: placement.durationInFrames });
        }
      }
    }, [episode.versions]);
    const seek = (ms) => {
      player.seekTo(framesOf2(ms));
    };
    const segments = segmentsOfEpisode(episode);
    const pictures = pictureItems(state);
    const selectedItem = state.selectedId === null ? void 0 : state.items.find((item) => item.id === state.selectedId);
    const selected = selectedItem === void 0 ? void 0 : pictures.find((item) => item.id === selectedItem.id);
    const position = selected === void 0 ? -1 : pictures.indexOf(selected);
    const chosen = selected === void 0 ? void 0 : segments.find((segment) => segment.id === segmentOfClip(selected));
    const busy = chosen !== void 0 && (episode.busy ?? []).includes(chosen.id);
    const request = chosen === void 0 ? void 0 : { episode: episode.number, segment: chosen.id, shots: chosen.shots.map((shot) => shot.id), fromMs: chosen.fromMs, ms: chosen.ms };
    const price = request === void 0 ? null : host.quote(request);
    const into = selected === void 0 ? void 0 : (state.transitions ?? []).find((transition) => transition.incomingItemId === selected.id);
    const span = cut.segments[position];
    const total = cut.totalMs;
    const music = state.items.find((item) => item.track === SOUND_TRACKS.bgm)?.volume ?? 0.35;
    const voice = pictures[0]?.volume ?? 1;
    const setCues = (next) => {
      commands.applyDoc({ ...editor.doc, museCues: next });
    };
    const editCue = (id, text) => {
      setCues(cues.map((cue) => cue.id === id ? { ...cue, text } : cue));
    };
    const retimeCue = (id, which, shownMs, typed) => {
      const wanted = parseSeconds(typed);
      const cue = cues.find((item) => item.id === id);
      if (wanted === void 0 || cue === void 0) return;
      const next = Math.max(0, cue[which] + wanted - shownMs);
      setCues(cues.map((item) => item.id !== id ? item : which === "startMs" ? { ...item, startMs: Math.min(next, item.endMs - 100) } : { ...item, endMs: Math.max(next, item.startMs + 100) }));
    };
    const setTexts = (next) => {
      commands.applyDoc({ ...editor.doc, museTexts: next });
    };
    const editText = (id, patch) => {
      setTexts(texts.map((text) => text.id === id ? { ...text, ...patch } : text));
    };
    const retimeText = (id, which, typed) => {
      const text = texts.find((item) => item.id === id);
      if (text === void 0) return;
      if (which === "endMs" && typed.trim() === "") {
        const { endMs: _end, ...rest } = text;
        setTexts(texts.map((item) => item.id === id ? rest : item));
        return;
      }
      const wanted = parseSeconds(typed);
      if (wanted === void 0) return;
      if (which === "startMs") editText(id, { startMs: Math.max(0, Math.min(wanted, (text.endMs ?? total) - 100)) });
      else editText(id, { endMs: Math.max(wanted, text.startMs + 100) });
    };
    const setTransition = (type) => {
      if (selected === void 0 || position < 1) return;
      if (type === "") {
        if (into !== void 0) commands.removeTransition(into.id);
        return;
      }
      if (into === void 0) commands.addTransition(selected.id, type);
      else commands.setTransition(into.id, { type });
    };
    const toggleEffect = (kind) => {
      if (selected === void 0) return;
      const effects = effectsOf(selected.props);
      commands.updateItemProps(selected.id, { effects: effects.includes(kind) ? effects.filter((effect) => effect !== kind) : [...effects, kind] });
    };
    const toggleSpeed = (kind) => {
      if (selected === void 0) return;
      commands.setItemSpeed(selected.id, speedOf(rateOf(selected)) === kind ? 1 : SPEEDS[kind]);
    };
    const volumeAll = (track, value) => {
      const ids = state.items.filter((item) => track === "V1" ? item.track === "V1" && item.kind === "video" : item.track === track).map((item) => item.id);
      commands.batch(ids.map((id) => ({ type: "setVolume", id, volume: value })), "volume");
    };
    const placeSound = async (kind, entry) => {
      if (host.fetchSound === void 0) return;
      const sound = await host.fetchSound(kind, entry.id);
      const atFrame = framesOf2(now);
      const totalFrames = pictures.reduce((end, item) => Math.max(end, item.startFrame + item.durationInFrames), 0);
      const ms = sound.ms ?? entry.ms ?? (kind === "bgm" ? total - now : 2e3);
      const track = SOUND_TRACKS[kind];
      const actions = [];
      let durationInFrames = Math.max(1, framesOf2(ms));
      if (kind === "bgm") {
        for (const item of state.items.filter((other) => other.track === track)) {
          if (item.startFrame >= atFrame) actions.push({ type: "remove", id: item.id });
          else if (item.startFrame + item.durationInFrames > atFrame) actions.push({ type: "retime", id: item.id, durationInFrames: atFrame - item.startFrame });
        }
        durationInFrames = Math.max(1, Math.min(durationInFrames, totalFrames - atFrame));
      }
      const id = `${kind}:${String(Date.now().toString(36))}`;
      actions.push({ type: "add", startFrame: atFrame, item: {
        id,
        track,
        kind: "audio",
        name: sound.name,
        src: sound.path,
        srcInFrame: 0,
        durationInFrames,
        volume: kind === "bgm" ? music : 1,
        props: { name: sound.name }
      } });
      commands.batch(actions, kind === "bgm" ? "music" : "sound effect");
    };
    const cite = (whole) => {
      if (host.cite === void 0) return;
      if (whole || span === void 0 || chosen === void 0) {
        host.cite({ episode: episode.number, fromMs: 0, toMs: total, lines: placed.map((cue) => cue.text), shots: segments.flatMap((segment) => segment.shots.map((shot) => shot.id)) });
        return;
      }
      host.cite({
        episode: episode.number,
        segment: chosen.id,
        index: position + 1,
        fromMs: span.startMs,
        toMs: span.startMs + span.ms,
        src: span.src,
        srcInMs: span.srcInMs,
        srcOutMs: span.srcOutMs,
        lines: placed.filter((cue) => cue.endMs > span.startMs && cue.startMs < span.startMs + span.ms).map((cue) => cue.text),
        shots: chosen.shots.map((shot) => shot.id)
      });
    };
    const split = () => {
      const target = pictures.find((item) => framesOf2(now) > item.startFrame && framesOf2(now) < item.startFrame + item.durationInFrames);
      if (target !== void 0) commands.splitItem(target.id, framesOf2(now));
    };
    const speakers = [...new Set(cues.flatMap((cue) => cue.speaker === void 0 ? [] : [cue.speaker]))];
    const rows = cues.flatMap((cue) => {
      const pieces = placed.filter((piece) => piece.cue === cue.id);
      const first = pieces[0];
      return first === void 0 ? [] : [{ cue, first, last: pieces.at(-1) ?? first }];
    });
    const current = rows.find((row) => now >= msOf2(framesOf2(row.first.startMs)) && now < row.last.endMs)?.cue.id;
    const exported = setting.exports?.[episode.number];
    const shown = exported === void 0 || exported === hidden ? void 0 : exported;
    const subs = /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-panel ec-right", "aria-label": t("Subtitles"), children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-subhead", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "text" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ec-cnt", children: String(rows.length + texts.length) }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ec-gap" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ec-styletag", children: t("Zhuque Fangsong") })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-plist", children: [
        texts.map((text) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: `ec-line ec-tline${text.id === picked ? " now" : ""}`, children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "ec-lt", onClick: () => {
            seek(text.startMs);
            setPicked(text.id);
          }, children: seconds(text.startMs) }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-lx", children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("small", { children: t("Watermark") }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
              "input",
              {
                value: text.text,
                "aria-label": t("Watermark"),
                onFocus: () => {
                  commands.beginHistoryGesture();
                  setPicked(text.id);
                },
                onBlur: () => {
                  commands.endHistoryGesture();
                },
                onChange: (event) => {
                  editText(text.id, { text: event.target.value });
                }
              }
            ),
            text.id !== picked ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-ledit", children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "ec-times", children: [
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("input", { defaultValue: seconds(text.startMs), "aria-label": t("Start"), onBlur: (event) => {
                  retimeText(text.id, "startMs", event.target.value);
                } }, `s${String(text.startMs)}`),
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("i", { children: "\u2013" }),
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
                  "input",
                  {
                    defaultValue: text.endMs === void 0 ? "" : seconds(text.endMs),
                    placeholder: t("To the end"),
                    "aria-label": t("End"),
                    onBlur: (event) => {
                      retimeText(text.id, "endMs", event.target.value);
                    }
                  },
                  `e${String(text.endMs)}`
                )
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ec-seg-choice", role: "group", "aria-label": t("Place"), children: PLACES.map(([key, x, y]) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
                "button",
                {
                  type: "button",
                  "aria-pressed": Math.abs(text.x - x) < 1e-3 && Math.abs(text.y - y) < 1e-3,
                  title: t(key),
                  "aria-label": t(key),
                  onClick: () => {
                    editText(text.id, { x, y });
                  },
                  children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("i", { className: `ec-corner ec-${key.replaceAll(" ", "-").toLowerCase()}` })
                },
                key
              )) }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ec-seg-choice", role: "group", "aria-label": t("Size"), children: SIZES.map(([key, size]) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
                "button",
                {
                  type: "button",
                  "aria-pressed": text.size === size,
                  onClick: () => {
                    editText(text.id, { size });
                  },
                  children: t(key)
                },
                key
              )) })
            ] })
          ] })
        ] }, text.id)),
        rows.map(({ cue, first, last }) => {
          const color = cue.speaker === void 0 ? "var(--ec-line2)" : SPEAKER_COLORS[speakers.indexOf(cue.speaker) % SPEAKER_COLORS.length];
          return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: `ec-line${cue.id === current || cue.id === picked ? " now" : ""}`, style: { "--rc": color }, children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "ec-lt", onClick: () => {
              seek(first.startMs);
              setPicked(cue.id);
            }, children: seconds(first.startMs) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-lx", children: [
              cue.speaker === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("small", { children: cue.speaker }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
                "input",
                {
                  value: cue.text,
                  "aria-label": t("Subtitle text"),
                  onFocus: () => {
                    commands.beginHistoryGesture();
                    setPicked(cue.id);
                  },
                  onBlur: () => {
                    commands.endHistoryGesture();
                  },
                  onChange: (event) => {
                    editCue(cue.id, event.target.value);
                  }
                }
              ),
              cue.id !== picked ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ec-ledit", children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "ec-times", children: [
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("input", { defaultValue: seconds(first.startMs), "aria-label": t("Start"), onBlur: (event) => {
                  retimeCue(cue.id, "startMs", first.startMs, event.target.value);
                } }, `s${String(first.startMs)}`),
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("i", { children: "\u2013" }),
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("input", { defaultValue: seconds(last.endMs), "aria-label": t("End"), onBlur: (event) => {
                  retimeCue(cue.id, "endMs", last.endMs, event.target.value);
                } }, `e${String(last.endMs)}`)
              ] }) })
            ] })
          ] }, cue.id);
        })
      ] })
    ] });
    return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_jsx_runtime2.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(Head, { t, episodes, current: episode.number, onPick, total, children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "ec-icon", disabled: !editor.canUndo, "aria-label": t("Undo"), title: t("Undo"), onClick: () => {
          commands.undo();
        }, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "undo" }) }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "ec-icon", disabled: !editor.canRedo, "aria-label": t("Redo"), title: t("Redo"), onClick: () => {
          commands.redo();
        }, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "redo" }) }),
        host.cite === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "ec-icon", "aria-label": t("Quote the episode"), title: t("Quote the episode"), onClick: () => {
          cite(true);
        }, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "quote" }) }),
        host.export === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(ExportMenu, { t, draft: setting.draft === true, busy: exported?.status === "running", onPick: (kind) => {
          setHidden(void 0);
          host.export?.(cut, kind);
        } })
      ] }),
      episode.stale !== true ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-warn", role: "alert", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: t("The video of this episode changed after it was cut; the cut may not match the picture") }),
        host.reset === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "ec-btn ec-quiet", onClick: () => {
          unsaved.current = void 0;
          host.reset?.(episode.number);
        }, children: t("Start again") })
      ] }),
      shown === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(ExportResult, { t, state: shown, setting, host, onClose: () => {
        setHidden(shown);
      } }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-body", "data-nt": narrow, children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          Pick,
          {
            t,
            tab: narrow === "sub" ? tab : narrow,
            setTab: (next) => {
              setTab(next);
              setNarrow(next);
            },
            tabs,
            host,
            at: now,
            chosenIndex: position,
            chosen: selected === void 0 ? void 0 : { effects: effectsOf(selected.props), speed: speedOf(rateOf(selected)) },
            into: into?.type,
            canTransition: position >= 1,
            music,
            voice,
            onMusicVolume: (value) => {
              volumeAll(SOUND_TRACKS.bgm, value);
            },
            onVoiceVolume: (value) => {
              volumeAll("V1", value);
            },
            onMusic: placeSound,
            onEffect: toggleEffect,
            onSpeed: toggleSpeed,
            onTransition: setTransition
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-stagecol", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: `ec-stage${aspect > 1 ? " ec-wide" : ""}`, ref: stage, style: { "--ar": aspect }, children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ec-fxtag", ref: tag, hidden: true }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ec-sub", ref: line }),
            texts.map((text) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
              "div",
              {
                className: "ec-mark",
                "data-text": text.id,
                "data-from": text.startMs,
                "data-to": text.endMs ?? "",
                style: { right: `${String((1 - text.x) * 100)}%`, bottom: `${String((1 - text.y) * 100)}%`, fontSize: `calc(${String(text.size)} / 1080 * 100cqmin)` },
                children: text.text
              },
              text.id
            )),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: `ec-stagebtn${playing ? " on" : ""}`, "aria-label": playing ? t("Pause") : t("Play"), onClick: () => {
              player.toggle();
            }, children: playing ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ec-bigplay", children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "play" }) }) })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-transport", children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "ec-play", "aria-label": playing ? t("Pause") : t("Play"), onClick: () => {
              player.toggle();
            }, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: playing ? "pause" : "play" }) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "ec-time", children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { ref: time, children: "0:00.0" }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("i", { children: "/" }),
              clock(total)
            ] })
          ] })
        ] }),
        subs,
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ec-ntabs", role: "tablist", children: [...tabs, "sub"].map((name) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": narrow === name,
            className: `ec-t-${name}${narrow === name ? " on" : ""}`,
            onClick: () => {
              setNarrow(name);
              if (name !== "sub") setTab(name);
            },
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: name === "bgm" ? "music" : name === "sub" ? "text" : name }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: t(name === "bgm" ? "Music" : name === "sfx" ? "Sound effects" : name === "fx" ? "Effects" : "Subtitles") })
            ]
          },
          name
        )) })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-segbar", children: [
        selected === void 0 || span === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ec-hint" }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_jsx_runtime2.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("b", { className: "ec-segn", children: String(position + 1) }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ec-segd", children: `${seconds(span.ms)}s` }),
          [
            ...into === void 0 ? [] : [{ key: into.type, label: offeredTransitions().find(([type]) => type === into.type)?.[1] ?? into.type, drop: () => {
              setTransition("");
            } }],
            ...effectsOf(selected.props).map((kind) => ({ key: kind, label: EFFECTS.find(([name]) => name === kind)?.[1] ?? kind, drop: () => {
              toggleEffect(kind);
            } })),
            ...speedOf(rateOf(selected)) === void 0 ? [] : [{ key: "speed", label: EFFECTS.find(([name]) => name === speedOf(rateOf(selected)))?.[1] ?? "", drop: () => {
              commands.setItemSpeed(selected.id, 1);
            } }]
          ].map((chip) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "ec-fxc", children: [
            chip.label,
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", "aria-label": t("Remove"), onClick: chip.drop, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "close" }) })
          ] }, chip.key))
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ec-gap" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "ec-icon", "aria-label": t("Split at the playhead"), title: t("Split at the playhead"), onClick: split, children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "split" }) }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          "button",
          {
            type: "button",
            className: "ec-icon",
            disabled: selected === void 0 || pictures.length < 2,
            "aria-label": t("Delete"),
            title: t("Delete"),
            onClick: () => {
              if (selected !== void 0) commands.rippleDeleteItem(selected.id);
            },
            children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "trash" })
          }
        ),
        host.cite === void 0 || selected === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("button", { type: "button", className: "ec-btn ec-line-btn", onClick: () => {
          cite(false);
        }, children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "quote" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: t("Quote") })
        ] }),
        request === void 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("button", { type: "button", className: "ec-btn ec-line-btn", disabled: busy, onClick: () => {
          host.regenerate(request);
        }, children: [
          busy ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Ring, { percent: 40, size: 14 }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Glyph, { name: "regenerate" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: t("Regenerate") }),
          price === null ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("small", { children: yuan(price) })
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
        Lanes,
        {
          items: state.items,
          transitions: state.transitions ?? [],
          selectedId: state.selectedId,
          cues: placed,
          texts,
          totalMs: total,
          commands,
          seek,
          bindHead: (move) => {
            moveHead.current = move;
            move?.(now);
          },
          peaksOf: (src) => peaks[src],
          stripOf: (src) => strips[src],
          busy: episode.busy ?? [],
          fresh: Object.keys(episode.versions ?? {}),
          pickCue: (cue) => {
            setPicked(cue);
            setNarrow("sub");
          },
          labels: { remove: t("Remove"), watermark: t("Watermark") }
        }
      )
    ] });
  }
  function Card({ episodes, host, setting = {} }) {
    const t = (0, import_react3.useMemo)(() => copyFor(setting.language), [setting.language]);
    const listed = episodes.filter((item) => item.state !== "wait");
    const [chosen, setChosen] = (0, import_react3.useState)(void 0);
    const episode = listed.find((item) => item.number === chosen) ?? listed.find((item) => item.state === "done") ?? listed[0];
    const left = (0, import_react3.useRef)(/* @__PURE__ */ new Map());
    (0, import_react3.useEffect)(() => {
      if (setting.full !== true) return void 0;
      const onKey = (event) => {
        if (event.key === "Escape") host.leaveFull?.();
      };
      document.addEventListener("keydown", onKey);
      return () => {
        document.removeEventListener("keydown", onKey);
      };
    }, [setting.full]);
    return /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("section", { className: `ec${setting.full === true ? " ec-full" : ""}`, tabIndex: -1, children: episode === void 0 ? null : episode.state === "done" ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
      Edit,
      {
        episodes: listed,
        episode: reopened(episode, left.current.get(episode.number)),
        host,
        setting,
        t,
        onPick: setChosen,
        onCut: (cut) => {
          left.current.set(episode.number, { epoch: episode.epoch ?? 0, cut });
        }
      },
      `${String(episode.number)}:${String(episode.epoch ?? 0)}`
    ) : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_jsx_runtime2.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Head, { t, episodes: listed, current: episode.number, onPick: setChosen }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ec-making", children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ec-bigwrap", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ec-big", style: { "--p": episode.progress ?? 0 } }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("b", { children: `${String(episode.progress ?? 0)}%` })
      ] }) })
    ] }) });
  }

  // integrations/muse-cut/card/main.tsx
  var import_jsx_runtime3 = __toESM(require_jsx_runtime(), 1);
  function mount(element, options) {
    const root = (0, import_client.createRoot)(element);
    let setting = options.setting ?? {};
    let shown = options.episodes;
    const draw = (episodes, next) => {
      shown = episodes;
      if (next !== void 0) setting = next;
      root.render(/* @__PURE__ */ (0, import_jsx_runtime3.jsx)(Card, { episodes: shown, host: options.host, setting }));
    };
    draw(options.episodes);
    return { update: draw, destroy: () => {
      root.unmount();
    } };
  }
  return __toCommonJS(main_exports);
})();
