package cn.airport.ingest;

import java.io.ByteArrayInputStream;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeParseException;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.xml.sax.SAXParseException;
import org.xml.sax.helpers.DefaultHandler;

record FlightMessage(String messageId, String flightId, long sourceVersion, boolean patch,
                     Map<String,String> fields) {
    static final String NAMESPACE = "urn:airport:acdm:simulation:1";
    static final int MAX_BYTES = 65536;
    private static final Set<String> NAMES = Set.of("Airport", "FlightNo", "Direction",
            "OperationDate", "Stand", "ScheduledAt", "EstimatedAt", "Status");

    static FlightMessage parse(byte[] bytes) {
        if (bytes.length == 0 || bytes.length > MAX_BYTES) throw invalid("消息长度");
        try {
            var factory = DocumentBuilderFactory.newInstance();
            factory.setNamespaceAware(true);
            factory.setXIncludeAware(false);
            factory.setExpandEntityReferences(false);
            factory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
            factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
            factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "");
            factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_SCHEMA, "");
            factory.setAttribute("jdk.xml.maxElementDepth", "4");
            var builder = factory.newDocumentBuilder();
            builder.setErrorHandler(new DefaultHandler() {
                @Override public void error(SAXParseException ex) throws SAXParseException { throw ex; }
                @Override public void fatalError(SAXParseException ex) throws SAXParseException { throw ex; }
            });
            Element root = builder.parse(new ByteArrayInputStream(bytes)).getDocumentElement();
            if (!NAMESPACE.equals(root.getNamespaceURI()) ||
                    !"FlightDynamic".equals(root.getLocalName())) throw invalid("根元素/协议版本");
            validateAttributes(root, Set.of("messageId","flightId","sourceVersion","mode"));
            String messageId = matching(root.getAttribute("messageId"), "[A-Za-z0-9_.:-]{1,96}", "messageId");
            String flightId = matching(root.getAttribute("flightId"), "[A-Za-z0-9_.:-]{1,64}", "flightId");
            long version = Long.parseLong(matching(root.getAttribute("sourceVersion"), "[1-9][0-9]{0,17}", "sourceVersion"));
            String mode = root.hasAttribute("mode") ? root.getAttribute("mode") : "SNAPSHOT";
            if (!Set.of("SNAPSHOT", "PATCH").contains(mode)) throw invalid("mode");
            Map<String,String> fields = new HashMap<>();
            for (Node node = root.getFirstChild(); node != null; node = node.getNextSibling()) {
                if (!(node instanceof Element child)) {
                    if (node.getNodeType() == Node.TEXT_NODE && node.getTextContent().isBlank()) continue;
                    if (node.getNodeType() == Node.COMMENT_NODE) continue;
                    throw invalid("元素内容");
                }
                String key = child.getLocalName();
                if (!NAMESPACE.equals(child.getNamespaceURI()) || !NAMES.contains(key) ||
                        fields.containsKey(key) || child.getElementsByTagName("*").getLength() != 0) throw invalid("字段或基数");
                validateAttributes(child, Set.of());
                fields.put(key, normalize(key, child.getTextContent().strip()));
            }
            if (fields.isEmpty()) throw invalid("空变更");
            if (mode.equals("SNAPSHOT")) {
                for (String key : NAMES) {
                    if (!key.equals("EstimatedAt") && !fields.containsKey(key)) throw invalid("缺少 " + key);
                }
            }
            return new FlightMessage(messageId,flightId,version,mode.equals("PATCH"),Map.copyOf(fields));
        } catch (IllegalArgumentException ex) {
            throw ex;
        } catch (Exception ex) {
            throw invalid("XML 格式或日期");
        }
    }

    private static void validateAttributes(Element element, Set<String> allowed) {
        for (int i=0; i<element.getAttributes().getLength(); i++) {
            var attr = element.getAttributes().item(i);
            if (XMLConstants.XMLNS_ATTRIBUTE_NS_URI.equals(attr.getNamespaceURI())) continue;
            if (attr.getNamespaceURI() != null || !allowed.contains(attr.getNodeName())) throw invalid("未知属性");
        }
    }

    private static String normalize(String key, String value) {
        return switch (key) {
            case "Airport" -> matching(value,"[A-Z0-9]{3,8}",key);
            case "FlightNo" -> matching(value,"[A-Z0-9]{2,16}",key);
            case "Stand" -> matching(value,"[A-Za-z0-9_-]{1,32}",key);
            case "Direction" -> matching(value,"ARR|DEP",key);
            case "Status" -> matching(value,"SCHEDULED|DELAYED|CANCELLED",key);
            case "OperationDate" -> boundedDate(LocalDate.parse(value)).toString();
            case "EstimatedAt", "ScheduledAt" -> {
                if (key.equals("EstimatedAt") && value.isEmpty()) yield "";
                try {
                    LocalDateTime time = OffsetDateTime.parse(value).withOffsetSameInstant(ZoneOffset.UTC).toLocalDateTime();
                    boundedDate(time.toLocalDate());
                    if (time.getNano() % 1000 != 0) throw invalid(key + " 精度超过微秒");
                    yield time.toString();
                } catch (DateTimeParseException ex) { throw invalid(key + " 需显式时区"); }
            }
            default -> throw invalid(key);
        };
    }

    private static LocalDate boundedDate(LocalDate date) {
        if (date.getYear()<1000 || date.getYear()>9999) throw invalid("日期超出范围");
        return date;
    }

    private static String matching(String value,String pattern,String label) {
        if (!value.matches(pattern)) throw invalid(label);
        return value;
    }

    private static IllegalArgumentException invalid(String field) {
        return new IllegalArgumentException("模拟协议校验失败：" + field);
    }
}
