// 诊断作答的长度上限（服务端与客户端组件共用；不引用任何服务端模块）。
/** 简答作答（道法，format = text）的字数上限：与 BFF 诊断接口的上限一致（services/bff/openapi/diagnosis.v0.yaml）；BFF 再按会话的学科收紧 */
export const MAX_TEXT_ANSWER = 4000;
