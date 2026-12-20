import Foundation

public enum SessionFailure: String, Error {
  case configuration = "NATIVE_CONFIGURATION_REQUIRED"
  case request = "NATIVE_REQUEST_REJECTED"
  case response = "NATIVE_RESPONSE_REJECTED"
  case redirect = "NATIVE_REDIRECT_REJECTED"
  case storage = "NATIVE_STORAGE_UNAVAILABLE"
  case network = "NATIVE_NETWORK_UNAVAILABLE"
}

public struct SessionConfiguration: Sendable {
  public let origin: String
  public let tenant: String
  public let appVersion: String
  public let appBuild: String
  public var authPath: String { "/user/api/v1/\(tenant)/auth" }
  public var keychainScope: String { "\(origin)|\(tenant)" }

  public init(origin: String, tenant: String, appVersion: String, appBuild: String) throws {
    // Reviewed first-party origins. There is deliberately no default server.
    var origins = ["https://lk2.padlhub.su"]
    #if DEBUG
      origins.append("https://lk.nano.padlhub.su")
      // Disposable test stand (deploy/test-stand); Debug builds only.
      origins.append("https://test.lk2.padlhub.su")
    #endif
    guard origins.contains(origin),
      tenant.range(of: "^[a-z0-9][a-z0-9-]{1,62}$", options: .regularExpression) != nil
    else { throw SessionFailure.configuration }
    self.origin = origin
    self.tenant = tenant
    self.appVersion = appVersion
    self.appBuild = appBuild
  }
}

public enum SessionOperation: String, Sendable {
  case challenge, verify, refresh, logout, context, read, notification, customerDisplay, monthlyPurchase, quarterCreate, gameCancel, stationMessage, stationStream, tournamentChat, tournament, messaging, training, selfLeave, gameJoin, profileSettings
}

public struct SessionRequest: Sendable {
  public let operation: SessionOperation
  public let challengeID: String?
  public let headers: [String: String]
  public let body: String?
  public let read: CabinetRead?
  public let notification: NotificationCommand?
  public let profileSettings:ProfileSettingsRequest?
  public let gameJoin:GameJoinRequest?
  public let selfLeave: SelfLeaveRequest?
  public let training: TrainingRequest?
  public let messaging: MessagingCommand?
  public let tournament: TournamentRequest?
  public let tournamentChat: TournamentChatRequest?
  public let stationStream: StationStreamRequest?
  public let stationMessage: StationMessageRequest?
  public let gameCancel: GameCancelRequest?
  public let monthlyPurchase: MonthlyPurchaseRequest?
  public let quarterCreate: QuarterCreateRequest?

  public init(
    operation: SessionOperation, challengeID: String? = nil,
    headers: [String: String] = [:], body: String? = nil, read: CabinetRead? = nil, notification: NotificationCommand? = nil, monthlyPurchase: MonthlyPurchaseRequest? = nil, quarterCreate: QuarterCreateRequest? = nil, gameCancel: GameCancelRequest? = nil, stationMessage: StationMessageRequest? = nil, stationStream: StationStreamRequest? = nil, tournamentChat: TournamentChatRequest? = nil, tournament: TournamentRequest? = nil, messaging: MessagingCommand? = nil, training: TrainingRequest? = nil, selfLeave: SelfLeaveRequest? = nil, gameJoin:GameJoinRequest? = nil, profileSettings:ProfileSettingsRequest? = nil
  ) {
    self.operation = operation
    self.challengeID = challengeID
    self.headers = headers
    self.body = body
    self.read = read
    self.notification = notification
    self.tournament = tournament
    self.monthlyPurchase = monthlyPurchase
    self.quarterCreate = quarterCreate
    self.gameCancel = gameCancel
    self.stationMessage = stationMessage
    self.stationStream = stationStream
    self.tournamentChat = tournamentChat
    self.messaging = messaging
    self.training = training
    self.selfLeave = selfLeave
    self.gameJoin = gameJoin
    self.profileSettings = profileSettings
  }

  func urlRequest(configuration: SessionConfiguration) throws -> URLRequest {
    if operation == .monthlyPurchase {
      guard let monthlyPurchase,challengeID==nil,read==nil,notification==nil,quarterCreate==nil,gameCancel==nil,stationMessage==nil,stationStream==nil,tournamentChat==nil,tournament==nil,messaging==nil,training==nil,selfLeave==nil,gameJoin==nil,profileSettings==nil else {throw SessionFailure.request}
      return try monthlyPurchase.urlRequest(configuration:configuration,headers:headers,body:body)
    }
    guard monthlyPurchase == nil else {throw SessionFailure.request}
    guard messaging == nil || operation == .messaging else { throw SessionFailure.request }
    if operation == .profileSettings {
      guard let profileSettings,challengeID==nil,read==nil,notification==nil,quarterCreate==nil,gameCancel==nil,stationMessage==nil,stationStream==nil,tournamentChat==nil,tournament==nil,training==nil,selfLeave==nil,gameJoin==nil else {throw SessionFailure.request}
      return try profileSettings.urlRequest(configuration:configuration,headers:headers,body:body)
    }
    guard profileSettings==nil else {throw SessionFailure.request}
    if operation == .gameJoin {
      guard let gameJoin,challengeID==nil,read==nil,notification==nil,quarterCreate==nil,gameCancel==nil,stationMessage==nil,stationStream==nil,tournamentChat==nil,tournament==nil,training==nil,selfLeave==nil else{throw SessionFailure.request}
      return try gameJoin.urlRequest(configuration:configuration,headers:headers,body:body)
    }
    guard gameJoin==nil else{throw SessionFailure.request}
    if operation == .selfLeave {
      guard let selfLeave,challengeID == nil,read == nil,notification == nil,quarterCreate == nil,gameCancel == nil,stationMessage == nil,stationStream == nil,tournamentChat == nil,tournament == nil,training == nil else {throw SessionFailure.request}
      return try selfLeave.urlRequest(configuration:configuration,headers:headers,body:body)
    }
    guard selfLeave == nil else {throw SessionFailure.request}
    if operation == .training {
      guard let training, challengeID == nil,read == nil,notification == nil,quarterCreate == nil,gameCancel == nil,stationMessage == nil,stationStream == nil,tournamentChat == nil,tournament == nil else {throw SessionFailure.request}
      return try training.urlRequest(configuration:configuration,headers:headers,body:body)
    }
    guard training == nil else {throw SessionFailure.request}
    if operation == .tournament {
      guard let tournament, challengeID == nil, read == nil, notification == nil, quarterCreate == nil, gameCancel == nil, stationMessage == nil, stationStream == nil, tournamentChat == nil else { throw SessionFailure.request }
      return try tournament.urlRequest(configuration: configuration, headers: headers, body: body)
    }
    guard tournament == nil else { throw SessionFailure.request }
    if operation == .tournamentChat {
      guard let tournamentChat, challengeID == nil, read == nil, notification == nil, quarterCreate == nil, gameCancel == nil, stationMessage == nil, stationStream == nil else {throw SessionFailure.request}
      return try tournamentChat.urlRequest(configuration:configuration,headers:headers,body:body)
    }
    guard tournamentChat == nil else {throw SessionFailure.request}
    if operation == .stationStream {
      guard let stationStream, challengeID == nil, read == nil, notification == nil, quarterCreate == nil, gameCancel == nil, stationMessage == nil else {throw SessionFailure.request}
      return try stationStream.urlRequest(configuration:configuration,headers:headers,body:body)
    }
    guard stationStream == nil else {throw SessionFailure.request}
    if operation == .stationMessage {
      guard let stationMessage, challengeID == nil, read == nil, notification == nil, quarterCreate == nil, gameCancel == nil else {throw SessionFailure.request}
      return try stationMessage.urlRequest(configuration:configuration,headers:headers,body:body)
    }
    guard stationMessage == nil else {throw SessionFailure.request}
    if operation == .gameCancel {
      guard let gameCancel, challengeID == nil, read == nil, notification == nil, quarterCreate == nil else {throw SessionFailure.request}
      return try gameCancel.urlRequest(configuration:configuration,headers:headers,body:body)
    }
    guard gameCancel == nil else {throw SessionFailure.request}
    if operation == .quarterCreate {
      guard let quarterCreate, challengeID == nil, read == nil, notification == nil else {throw SessionFailure.request}
      return try quarterCreate.urlRequest(configuration:configuration,headers:headers,body:body)
    }
    guard quarterCreate == nil else {throw SessionFailure.request}
    var path = configuration.authPath
    let method: String
    switch operation {
    case .monthlyPurchase, .quarterCreate, .gameCancel, .stationMessage, .stationStream, .tournamentChat, .tournament, .training, .selfLeave, .gameJoin, .profileSettings: throw SessionFailure.request
    case .challenge:
      path += "/challenges"
      method = "POST"
    case .verify:
      guard let id = challengeID, UUID(uuidString: id) != nil else { throw SessionFailure.request }
      path += "/challenges/\(id)/verify"
      method = "POST"
    case .refresh:
      path += "/session/refresh"
      method = "POST"
    case .logout:
      path += "/session"
      method = "DELETE"
    case .context:
      path = "/user/api/v1/\(configuration.tenant)/context"
      method = "GET"
    case .customerDisplay:
      path = "/user/api/v1/\(configuration.tenant)/customer-displays"
      method = "POST"
    case .notification:
      guard let notification else {throw SessionFailure.request}
      path = try notification.path(configuration: configuration)
      method = notification.method
    case .messaging:
      guard let messaging else { throw SessionFailure.request }
      path = try messaging.path(configuration: configuration)
      method = messaging.method
    case .read:
      guard read != nil else { throw SessionFailure.request }
      method = "GET"
    }
    guard challengeID == nil || operation == .verify,
      read == nil || operation == .read,
      notification == nil || operation == .notification,
      messaging == nil || operation == .messaging,
      let url = try read?.url(configuration: configuration) ?? URL(string: configuration.origin + path)
    else { throw SessionFailure.request }
    var request = URLRequest(
      url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
    request.httpMethod = method
    request.httpShouldHandleCookies = false
    let allowed = Set([
      "accept", "content-type", "idempotency-key", "x-correlation-id",
      "x-app-platform", "x-app-version", "x-app-build", "x-session-intent", "authorization",
    ])
    var normalized: [String: String] = [:]
    for (name, value) in headers {
      let name = name.lowercased()
      guard allowed.contains(name), normalized[name] == nil, value.utf8.count <= 8192,
        !value.contains("\r"), !value.contains("\n")
      else { throw SessionFailure.request }
      normalized[name] = value
    }
    if operation == .customerDisplay {
      let uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
      func matches(_ value: String, _ pattern: String) -> Bool {
        value.range(of: pattern, options: .regularExpression) == value.startIndex..<value.endIndex
      }
      // Only the SDK's exact serialization, including the fixed Russian PAID template.
      guard normalized["content-type"] == "application/json", normalized["x-app-platform"] == "ios",
        let key = normalized["idempotency-key"], matches(key, uuid),
        let correlation = normalized["x-correlation-id"], matches(correlation, uuid),
        let bearer = normalized["authorization"], matches(bearer, "Bearer [A-Za-z0-9._-]{8,8192}"),
        let body, body.utf8.count <= 1024,
        matches(body, #"\{"action":"issue","operationId":"\#(uuid)"\}"#) ||
          matches(body, #"\{"action":"confirm","receiptId":"\#(uuid)","templateCode":"PAID","locale":"ru-RU"\}"#)
      else { throw SessionFailure.request }
      request.setValue(bearer, forHTTPHeaderField: "Authorization")
      request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = Data(body.utf8)
    } else if operation == .messaging {
      guard let authorization = normalized["authorization"],
        authorization.range(of: "^Bearer \\S+$", options: .regularExpression) != nil
      else { throw SessionFailure.request }
      request.setValue(authorization, forHTTPHeaderField: "Authorization")
      if messaging?.isTicket == true {
        guard normalized["idempotency-key"] == nil else { throw SessionFailure.request }
      } else {
        guard let key = normalized["idempotency-key"],
          key.range(of: "^[A-Za-z0-9._:-]{16,128}$", options: .regularExpression) != nil
        else { throw SessionFailure.request }
        request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
      }
    } else if operation == .notification {
      guard let authorization=normalized["authorization"], authorization.hasPrefix("Bearer "), authorization.count>7,
        let key=normalized["idempotency-key"],key.range(of:"^[A-Za-z0-9._:-]{16,128}$",options:.regularExpression) != nil else {throw SessionFailure.request}
      request.setValue(authorization,forHTTPHeaderField:"Authorization")
      request.setValue(key,forHTTPHeaderField:"Idempotency-Key")
    } else if operation == .context || (operation == .read && read?.resource.isPublic == false) {
      guard let authorization = normalized["authorization"], authorization.hasPrefix("Bearer "),
        authorization.count > 7
      else { throw SessionFailure.request }
      request.setValue(authorization, forHTTPHeaderField: "Authorization")
      guard normalized["idempotency-key"] == nil else { throw SessionFailure.request }
    } else if operation == .read {
      guard normalized["authorization"] == nil, normalized["idempotency-key"] == nil
      else { throw SessionFailure.request }
    } else {
      guard normalized["authorization"] == nil,
        let key = normalized["idempotency-key"],
        key.range(of: "^[A-Za-z0-9._:-]{16,128}$", options: .regularExpression) != nil
      else { throw SessionFailure.request }
      request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
    }
    let intent = operation == .refresh ? "refresh" : operation == .logout ? "logout" : nil
    guard normalized["x-session-intent"] == intent else { throw SessionFailure.request }
    if let intent { request.setValue(intent, forHTTPHeaderField: "X-Session-Intent") }
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.setValue(
      normalized["x-correlation-id"] ?? UUID().uuidString,
      forHTTPHeaderField: "X-Correlation-ID")
    request.setValue("ios", forHTTPHeaderField: "X-App-Platform")
    request.setValue(configuration.appVersion, forHTTPHeaderField: "X-App-Version")
    request.setValue(configuration.appBuild, forHTTPHeaderField: "X-App-Build")
    if operation == .challenge || operation == .verify {
      guard let body, let data = body.data(using: .utf8), data.count <= 4096,
        let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
      else { throw SessionFailure.request }
      if operation == .challenge {
        guard Set(object.keys) == ["method", "phone"], object["method"] as? String == "phone_otp",
          let phone = object["phone"] as? String,
          phone.range(of: "^\\+7[0-9]{10}$", options: .regularExpression) != nil
        else { throw SessionFailure.request }
      } else {
        guard Set(object.keys) == ["code", "acceptance"], let code = object["code"] as? String,
          code.range(of: "^[0-9]{4}$", options: .regularExpression) != nil,
          let acceptance = object["acceptance"] as? [String: Any],
          Set(acceptance.keys) == ["publicOfferAccepted", "personalDataPolicyAccepted"],
          acceptance["publicOfferAccepted"] as? Bool == true,
          acceptance["personalDataPolicyAccepted"] as? Bool == true
        else { throw SessionFailure.request }
      }
      request.httpBody = data
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    } else if operation == .messaging {
      request.httpBody = try messaging?.validatedBody(body, key: normalized["idempotency-key"])
      if request.httpBody != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
    } else if operation == .notification {
      request.httpBody = try notification?.validatedBody(body)
      if request.httpBody != nil {request.setValue("application/json",forHTTPHeaderField:"Content-Type")}
    } else if body != nil && operation != .customerDisplay {
      throw SessionFailure.request
    }
    return request
  }
}

public struct SessionResponse: Sendable {
  public let status: Int
  public let headers: [String: String]
  public let body: String

  static let signedOut = SessionResponse(
    status: 401, headers: ["Content-Type": "application/json"],
    body: "{\"code\":\"AUTH_SESSION_REVOKED\",\"message\":\"Session unavailable\"}")
  static let loggedOut = SessionResponse(status: 204, headers: [:], body: "")
}
