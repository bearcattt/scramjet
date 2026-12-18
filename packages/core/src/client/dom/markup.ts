/**
 * The markup sinks: every member that takes a string of HTML and parses it into
 * the document, and every one that serializes a subtree back out.
 *
 * Each of them is the same pair of operations - `rewriteHtml` on the way in,
 * `unrewriteHtml` on the way out - and the only thing that varies is which
 * element supplies the *foreign context*. HTML, SVG and MathML tokenize
 * differently, so a fragment parsed with the wrong one comes out as a different
 * tree; the rewriter has to be told which it is, and which element to ask
 * depends on where the fragment is going.
 *
 * https://html.spec.whatwg.org/multipage/dynamic-markup-insertion.html
 * https://html.spec.whatwg.org/multipage/parsing.html#html-fragment-parsing-algorithm
 */

import { ScramjetClient } from "@client/index";
import { Arguments, Returns, Type } from "@client/webidl";
import { nodeClient, trustedString } from "@client/trustedtypes";
import { rewriteHtml, unrewriteHtml } from "@rewriters/html";
import { ForeignContext } from "@/shared/rewriters/html";
import { isHtmlMimeType } from "@/shared/mime";
import { escapeText } from "@/shared/htmlparser";
import { HTML_NAMESPACE, mirroredAttributeName } from "@client/attributes";
import {
	Array_indexOf,
	Object_toString,
	String,
	String_indexOf,
	String_substring,
	String_toLowerCase,
} from "@/shared/snapshot";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const MATHML_NAMESPACE = "http://www.w3.org/1998/Math/MathML";

/** MathML's text integration points, whose children are parsed as HTML. */
const MATHML_TEXT_INTEGRATION_POINTS = ["mi", "mo", "mn", "ms", "mtext"];
/** SVG's HTML integration points. */
const SVG_HTML_INTEGRATION_POINTS = ["foreignObject", "desc", "title"];

/**
 * The tokenizer context *inside* `element` - what the fragment parsing
 * algorithm uses when `element` is the context element.
 *
 * Decided from the namespace and local name the element really has, read
 * through the natives. Not `instanceof`: that walks a prototype chain and a
 * `Symbol.hasInstance` the page controls, and a context the rewriter gets
 * wrong is markup it parses differently from the browser - `<style>` is raw
 * text in HTML and a container in SVG, which is the whole of an escape.
 *
 * https://html.spec.whatwg.org/multipage/parsing.html#html-integration-point
 * https://html.spec.whatwg.org/multipage/parsing.html#mathml-text-integration-point
 */
export function foreignContextForElement(
	client: ScramjetClient,
	element: Element,
): ForeignContext {
	const nElement = new client.native.Element(element);
	const namespace = nElement.namespaceURI;
	const local: string = nElement.localName;

	if (namespace === SVG_NAMESPACE) {
		return Array_indexOf(SVG_HTML_INTEGRATION_POINTS, local) !== -1
			? "html"
			: "svg";
	}

	if (namespace === MATHML_NAMESPACE) {
		if (Array_indexOf(MATHML_TEXT_INTEGRATION_POINTS, local) !== -1) {
			return "html";
		}
		if (local === "annotation-xml") {
			const encoding = nElement.getAttribute("encoding");
			const lowered = encoding === null ? "" : String_toLowerCase(encoding);
			if (lowered === "text/html" || lowered === "application/xhtml+xml") {
				return "html";
			}
		}

		return "math";
	}

	return "html";
}

/**
 * The tokenizer context `element` itself sits in - what its parent supplies,
 * which is what a fragment replacing or sitting beside it is parsed in.
 */
export function insideForeignContext(
	client: ScramjetClient,
	element: Element | null,
): ForeignContext {
	if (!element) return "html";

	const parent: Element | null = new client.native.Node(element).parentElement;

	return parent ? foreignContextForElement(client, parent) : "html";
}

export default function (client: ScramjetClient, _self: Self) {
	const text = client.text;

	const parse = (
		html: string,
		apisource: string,
		foreignContext: ForeignContext,
		contextElement?: Element,
	) =>
		rewriteHtml(html, client.context, client.meta, {
			loadScripts: false,
			inline: true,
			source: client.url.href,
			apisource,
			foreignContext,
			// a text element's content is RCDATA/RAWTEXT from the first
			// character - the fragment has no opening tag to tell the parser
			fragmentContext: contextElement
				? new client.native.Element(contextElement).localName
				: undefined,
		});

	const serialize = (
		html: string,
		foreignContext: ForeignContext,
		xmlMode?: boolean,
	) => unrewriteHtml(html, foreignContext, client.context, xmlMode);

	/**
	 * Whether `node`'s document is an XML one. Its serialization is the XML
	 * one - empty elements self-close, and HTML's rules do not apply.
	 *
	 * https://html.spec.whatwg.org/multipage/dynamic-markup-insertion.html#dom-element-outerhtml
	 */
	const inXmlDocument = (node: Node): boolean => {
		const owner = new client.native.Node(node).ownerDocument;
		if (!owner) return false;

		// the content type is not enough: a text/plain navigation is wrapped
		// in an HTML document that still reports text/plain. What decides the
		// serialization is whether the document is an XML one at all.
		return (
			String_indexOf(
				Object_toString(new client.native.Document(owner)),
				"XMLDocument",
			) !== -1
		);
	};

	/**
	 * The markup of a script or a style: its children, with each Text child
	 * serialized unescaped as the page wrote it - which the rewritten text in
	 * the document is not. Anything else under it serializes as it would
	 * anywhere; a comment appended by script is still a comment.
	 *
	 * https://html.spec.whatwg.org/multipage/parsing.html#serialising-html-fragments
	 */
	const rawTextMarkup = (element: Element, escape = false): string => {
		let out = "";
		for (
			let child = new client.native.Node(element).firstChild;
			child;
			child = new client.native.Node(child).nextSibling
		) {
			switch (text.type(child)) {
				case 3: // Text
				case 4: // CDATASection
					out += escape
						? escapeText(text.data(child as CharacterData))
						: text.data(child as CharacterData);
					break;
				case 8: // Comment
					out += `<!--${new client.native.CharacterData(child).data}-->`;
					break;
				case 7: {
					// ProcessingInstruction
					const pi = new client.native.ProcessingInstruction(child);
					out += `<?${pi.target} ${pi.data}>`;
					break;
				}
				case 1: // Element
					out += serialize(
						new client.native.Element(child).outerHTML,
						insideForeignContext(client, child as Element),
					);
					break;
			}
		}

		return out;
	};

	/**
	 * Whether `element` is a raw text element of *HTML* - a script or a style
	 * in the HTML namespace. The SVG ones share the names but are ordinary
	 * containers: their markup is parsed and serialized like anyone else's.
	 */
	const isHtmlRawText = (element: Element): boolean =>
		text.kind(element) !== null &&
		new client.native.Element(element).namespaceURI === HTML_NAMESPACE;

	/** The HTML text elements whose content is text, not markup. */
	const TEXT_CONTEXT_ELEMENTS = [
		"title",
		"textarea",
		"xmp",
		"iframe",
		"noembed",
		"noframes",
		// raw text in a browsing context, which is where a client runs:
		// scripting is enabled, so its content is not markup
		"noscript",
		"plaintext",
	];

	/**
	 * Whether `node` is an HTML text element - one whose content is text, not
	 * markup: `title` and `textarea` are RCDATA, the others RAWTEXT. Its sinks
	 * have nothing to rewrite, and must leave the browser's own parsing alone.
	 * (`script` and `style` are text too, but the text layer manages those.)
	 */
	const isTextContext = (node: Node | null): boolean => {
		if (!node || text.type(node) !== 1) return false;
		const nNode = new client.native.Element(node as Element);
		if (nNode.namespaceURI !== HTML_NAMESPACE) return false;

		return Array_indexOf(TEXT_CONTEXT_ELEMENTS, nNode.localName) !== -1;
	};

	/** Whether `node` is an HTML script or style, whose markup is its text. */
	const rawTextElement = (node: Node | null): boolean =>
		node !== null && text.type(node) === 1 && isHtmlRawText(node as Element);

	// https://html.spec.whatwg.org/multipage/dynamic-markup-insertion.html#dom-element-innerhtml
	client.Intercept(
		class extends Element {
			// the IDL union hands a TrustedHTML through as the object it is - that is
			// what the brand check is for - and on an engine with no TrustedHTML at
			// all the whole union degrades to a passthrough. the rewriters take a
			// string either way
			@Type("(TrustedHTML or [LegacyNullToEmptyString] DOMString)")
			set innerHTML(value: string) {
				// `tagName` rather than `innerHTML`: the brand check has to happen on
				// every path, and reading the native innerHTML to get one would
				// serialize the whole subtree for nothing
				void super.tagName;

				// The response's Trusted Types requirement is checked against what
				// the PAGE wrote, before any rewriting -- a rewritten string is not
				// the string the policy was asked about.
				const html = trustedString(
					nodeClient(client, this),
					value,
					"TrustedHTML",
					"Element innerHTML",
				);

				// a script or a style is a raw text element: its "markup" is never
				// parsed as markup, it is the element's source
				if (isHtmlRawText(this)) {
					text.setSource(this, html);

					return;
				}

				// any other text element parses its content as text, nothing to
				// rewrite - and rewriting it would escape it into the text
				if (isTextContext(this)) {
					super.innerHTML = html;

					return;
				}

				super.innerHTML = parse(
					html,
					"set Element.prototype.innerHTML",
					foreignContextForElement(client, this),
					this,
				);
			}

			@Type("(TrustedHTML or [LegacyNullToEmptyString] DOMString)")
			get innerHTML(): string {
				if (text.kind(this) !== null) {
					void super.tagName;

					return rawTextMarkup(this, !isHtmlRawText(this));
				}

				// a text element's content is text: serializing it back through a
				// parser would turn it into a tree it never was
				if (isTextContext(this)) return super.innerHTML;

				return serialize(
					super.innerHTML,
					foreignContextForElement(client, this),
				);
			}

			@Type("(TrustedHTML or [LegacyNullToEmptyString] DOMString)")
			set outerHTML(value: string) {
				// replacing a child of a script or a style: the fragment is parsed
				// in that element's raw text context, which makes it one Text node
				// holding the string as written - that is, more of the program
				const parent = super.parentNode;
				if (rawTextElement(parent)) {
					text.insertText(parent!, this, String(value));
					super.remove();
					// Blink's fragment replace merges adjacent Text, and the raw
					// text model keeps one live node for the whole program
					text.normalizeChildren(parent as Element);
					text.sync(parent as Element);

					return;
				}

				// in a text element the fragment is text, whatever it looks like,
				// and the native parser already knows how to read it there
				if (isTextContext(parent)) {
					super.outerHTML = String(value);

					return;
				}

				super.outerHTML = parse(
					String(value),
					"set Element.prototype.outerHTML",
					// the fragment replaces this element, so it is parsed in the
					// context its *parent* supplies
					insideForeignContext(client, this),
				);
			}

			@Type("(TrustedHTML or [LegacyNullToEmptyString] DOMString)")
			get outerHTML(): string {
				if (text.kind(this) !== null && !inXmlDocument(this)) {
					// a raw text element's children are its source, not markup, and
					// re-parsing the native serialization cannot tell an element the
					// page appended from text (nor where a `</script>` inside the
					// text ends). So only the start tag is serialized, from a
					// childless clone, and the rest is built as the page wrote it
					const nElement = new client.native.Element(this);
					const tag = String_toLowerCase(nElement.localName);

					if (!isHtmlRawText(this)) {
						// the foreign ones escape their text, so only the start tag
						// can be taken from the native serialization
						const empty = serialize(
							new client.native.Element(nElement.cloneNode(false)).outerHTML,
							foreignContextForElement(client, this),
						);
						const open = String_substring(
							empty,
							0,
							String_indexOf(empty, ">") + 1,
						);

						return open + rawTextMarkup(this, true) + `</${tag}>`;
					}

					const full = serialize(
						super.outerHTML,
						foreignContextForElement(client, this),
					);
					const openEnd = String_indexOf(full, ">") + 1;
					const closeStart = full.length - tag.length - 3;

					return (
						String_substring(full, 0, openEnd) +
						rawTextMarkup(this) +
						String_substring(full, closeStart)
					);
				}

				// the serialization starts with this element's own tag, so it has to
				// be re-parsed in the context that tag belongs to - its own, not
				// its parent's: a detached <image> in the SVG namespace parses as
				// an HTML <img> otherwise, and every camelCase SVG name is lost
				return serialize(
					super.outerHTML,
					foreignContextForElement(client, this),
					inXmlDocument(this),
				);
			}

			@Arguments("(TrustedHTML or DOMString)", "optional SetHTMLUnsafeOptions")
			@Returns("undefined")
			setHTMLUnsafe(html: string, options?: SetHTMLUnsafeOptions): void {
				// the same raw text context as `innerHTML`'s: the markup is the source
				if (isHtmlRawText(this)) {
					void super.tagName;
					text.setSource(this, String(html));

					return;
				}

				if (isTextContext(this)) {
					super.setHTMLUnsafe(String(html), options);

					return;
				}

				super.setHTMLUnsafe(
					parse(
						String(html),
						"Element.prototype.setHTMLUnsafe",
						foreignContextForElement(client, this),
						this,
					),
					options,
				);
			}

			// the sanitizing sibling of setHTMLUnsafe. what it removes is scripting,
			// not URLs, so everything it leaves behind still has to be rewritten
			@Arguments("DOMString", "optional SetHTMLOptions")
			@Returns("undefined")
			// eslint-disable-next-line scramjet-core/intercept-brand-check -- calls super.setHTML on every path; setHTML is missing from lib.dom
			setHTML(html: string, options?: SetHTMLOptions): void {
				// https://wicg.github.io/sanitizer-api/#set-and-filter-html - a
				// script context is refused outright, and a style's text survives the
				// sanitizer as text. the native still runs first on an empty string,
				// for the options' validation and the script case's no-op
				const what = isHtmlRawText(this) ? text.kind(this) : null;
				if (what !== null) {
					super.setHTML("", options);
					if (what === "style") text.setSource(this, String(html));

					return;
				}

				if (isTextContext(this)) {
					super.setHTML(String(html), options);

					return;
				}

				super.setHTML(
					parse(
						String(html),
						"Element.prototype.setHTML",
						foreignContextForElement(client, this),
						this,
					),
					options,
				);
			}

			@Arguments("optional GetHTMLOptions")
			@Returns("DOMString")
			getHTML(options?: GetHTMLOptions): string {
				// a raw text element serializes its children unescaped, so its markup
				// is its source - which the rewritten text in the document is not
				if (text.kind(this) !== null) {
					void super.getHTML(options);

					return rawTextMarkup(this, !isHtmlRawText(this));
				}

				if (isTextContext(this)) return super.getHTML(options);

				return serialize(
					super.getHTML(options),
					foreignContextForElement(client, this),
				);
			}

			@Arguments("DOMString", "(TrustedHTML or DOMString)")
			@Returns("undefined")
			insertAdjacentHTML(position: string, string: string): void {
				void super.tagName;

				const where = String_toLowerCase(String(position));

				// a fragment parsed in a script's or a style's context is a single
				// Text node, so inserting one there is `insertAdjacentText`
				const outside = where === "beforebegin" || where === "afterend";
				const inside = where === "afterbegin" || where === "beforeend";
				const target = outside ? super.parentNode : inside ? this : null;
				if (rawTextElement(target)) {
					const reference =
						where === "beforebegin"
							? (this as Node)
							: where === "afterend"
								? super.nextSibling
								: where === "afterbegin"
									? super.firstChild
									: null;
					text.insertText(target!, reference, String(string));

					return;
				}

				// beforebegin and afterend parse against this element's parent, the
				// other two against this element
				const context =
					where === "beforebegin" || where === "afterend"
						? insideForeignContext(client, this)
						: foreignContextForElement(client, this);

				if (isTextContext(target)) {
					super.insertAdjacentHTML(position as InsertPosition, String(string));

					return;
				}

				super.insertAdjacentHTML(
					position as InsertPosition,
					parse(
						String(string),
						"Element.prototype.insertAdjacentHTML",
						context,
						// beforebegin on the document element has a Document for a
						// parent, which the native refuses with
						// NoModificationAllowedError - only an element is a context
						target !== null && text.type(target) === 1
							? (target as Element)
							: undefined,
					),
				);
			}
		},
	);

	// a shadow root's markup is parsed against its host, which is the element
	// the fragment will be rendered inside
	client.Intercept(
		class extends ShadowRoot {
			@Type("(TrustedHTML or [LegacyNullToEmptyString] DOMString)")
			set innerHTML(value: string) {
				super.innerHTML = parse(
					String(value),
					"set ShadowRoot.prototype.innerHTML",
					foreignContextForElement(client, super.host),
				);
			}

			@Type("(TrustedHTML or [LegacyNullToEmptyString] DOMString)")
			get innerHTML(): string {
				return serialize(
					super.innerHTML,
					foreignContextForElement(client, super.host),
				);
			}

			@Arguments("(TrustedHTML or DOMString)", "optional SetHTMLUnsafeOptions")
			@Returns("undefined")
			setHTMLUnsafe(html: string, options?: SetHTMLUnsafeOptions): void {
				super.setHTMLUnsafe(
					parse(
						String(html),
						"ShadowRoot.prototype.setHTMLUnsafe",
						foreignContextForElement(client, super.host),
					),
					options,
				);
			}

			@Arguments("DOMString", "optional SetHTMLOptions")
			@Returns("undefined")
			setHTML(html: string, options?: SetHTMLOptions): void {
				super.setHTML(
					parse(
						String(html),
						"ShadowRoot.prototype.setHTML",
						foreignContextForElement(client, super.host),
					),
					options,
				);
			}

			@Arguments("optional GetHTMLOptions")
			@Returns("DOMString")
			getHTML(options?: GetHTMLOptions): string {
				return serialize(
					super.getHTML(options),
					foreignContextForElement(client, super.host),
				);
			}
		},
	);

	const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

	/**
	 * Give `copy`, a structural copy of `original`, the attributes and raw text
	 * the page sees on `original` - the ones `getAttribute`, `attributes` and
	 * `textContent` answer with - walking both trees in step, template contents
	 * included.
	 */
	const restoreCopy = (original: Node, copy: Node) => {
		const nOriginal = new client.native.Node(original);
		const type = nOriginal.nodeType;

		if (type === 1) {
			const nCopy = new client.native.Element(copy);
			const visible = client.attributes.nodes(original as Element);
			const map = new client.native.NamedNodeMap(nCopy.attributes);
			while (map.length > 0) nCopy.removeAttributeNode(map.item(0));
			for (let i = 0; i < visible.length; i++) {
				const attr = new client.native.Attr(visible[i]);
				const held = client.attributes.attrName(visible[i]);
				const name = mirroredAttributeName(held) || held;
				const value = client.attributes.visibleValue(visible[i]);
				// a null-namespace attribute can have a colon in its name - the HTML
				// parser makes them - which `setAttributeNS` would take for a prefix
				if (attr.namespaceURI === null) nCopy.setAttribute(name, value);
				else nCopy.setAttributeNS(attr.namespaceURI, name, value);
			}
		} else if (type === 3 || type === 4) {
			const parent = nOriginal.parentNode;
			if (
				parent &&
				new client.native.Node(parent).nodeType === 1 &&
				text.kind(parent as Element) !== null
			) {
				new client.native.CharacterData(copy).data = text.data(
					original as CharacterData,
				);
			}
		}

		let a = nOriginal.firstChild;
		let b = new client.native.Node(copy).firstChild;
		while (a && b) {
			restoreCopy(a, b);
			a = new client.native.Node(a).nextSibling;
			b = new client.native.Node(b).nextSibling;
		}

		if (
			type === 1 &&
			new client.native.Element(original).namespaceURI === HTML_NAMESPACE &&
			new client.native.Element(original).localName === "template"
		) {
			restoreCopy(
				new client.native.HTMLTemplateElement(original).content,
				new client.native.HTMLTemplateElement(copy).content,
			);
		}
	};

	/**
	 * A copy of `root` holding what the page wrote, in a document with no
	 * browsing context - so nothing in it loads, and no custom element in it
	 * is constructed - or null for a node with nothing to restore.
	 */
	const restoredCopy = (root: Node): Node | null => {
		const nRoot = new client.native.Node(root);
		const type = nRoot.nodeType;
		if (type !== 1 && type !== 3 && type !== 4 && type !== 9 && type !== 11) {
			return null;
		}

		let copy: Node;
		if (type === 9) {
			// a document's clone is one with no browsing context already
			copy = nRoot.cloneNode(true);
		} else {
			const owner = nRoot.ownerDocument;
			const inert: Document = new client.native.DOMImplementation(
				new client.native.Document(owner).implementation,
			).createHTMLDocument("");
			const nInert = new client.native.Document(inert);
			if (type === 11) {
				// a shadow root cannot be imported, but serializes as its
				// children, the same as any fragment
				copy = nInert.createDocumentFragment();
				const nCopy = new client.native.Node(copy);
				for (
					let child = nRoot.firstChild;
					child;
					child = new client.native.Node(child).nextSibling
				) {
					nCopy.appendChild(nInert.importNode(child, true));
				}
			} else {
				copy = nInert.importNode(root, true);
			}
		}

		restoreCopy(root, copy);

		return copy;
	};

	client.Intercept(
		class extends XMLSerializer {
			// the document holds rewritten attributes and scripts, and the mirrors
			// beside them, all of which the native would serialize as they are
			@Arguments("Node")
			@Returns("DOMString")
			serializeToString(root: Node): string {
				// the native first, for its own brand and argument checks
				const serialized = super.serializeToString(root);
				const copy = restoredCopy(root);

				return copy === null ? serialized : super.serializeToString(copy);
			}
		},
	);

	// https://html.spec.whatwg.org/multipage/dynamic-markup-insertion.html#dom-domparser-parsefromstring
	client.Intercept(
		class extends DOMParser {
			@Arguments("(TrustedHTML or DOMString)", "DOMParserSupportedType")
			@Returns("Document")
			parseFromString(string: string, type: DOMParserSupportedType): Document {
				const html = String(string);
				const mime = String(type);
				const isHtml = isHtmlMimeType(mime);

				// malformed XML is the browser's to report: the rewriter's parse
				// would repair it on the way through, and the page would never see
				// its `<parsererror>`
				if (!isHtml) {
					const original = super.parseFromString(
						html,
						mime as DOMParserSupportedType,
					);
					if (
						new client.native.Document(original).querySelector("parsererror")
					) {
						return original;
					}
				}

				return super.parseFromString(
					rewriteHtml(html, client.context, client.meta, {
						loadScripts: false,
						inline: true,
						source: client.url.href,
						apisource: "DOMParser.prototype.parseFromString",
						...(isHtml ? { scriptingEnabled: false } : { xmlMode: true }),
					}),
					mime as DOMParserSupportedType,
				);
			}
		},
	);
}
